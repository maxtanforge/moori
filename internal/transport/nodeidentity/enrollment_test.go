package nodeidentity_test

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
)

func tunnelClient(t *testing.T, c *nodeidentity.Client, addr string) *http.Client {
	t.Helper()
	transport := &http.Transport{TLSClientConfig: c.TLSConfig(), DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addr)
	}}
	t.Cleanup(transport.CloseIdleConnections)
	return &http.Client{Transport: transport, Timeout: 5 * time.Second}
}

func TestEnrollmentReplayAndMutualAuthentication(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	s, err := storage.Open(ctx, filepath.Join(dir, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	authPath := filepath.Join(dir, "authority")
	a, err := nodeidentity.LoadAuthority(authPath)
	if err != nil {
		t.Fatal(err)
	}
	token, g, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	ticket := a.Invitation(token)
	restarted, err := nodeidentity.LoadAuthority(authPath)
	if err != nil || restarted.Invitation(token) != ticket {
		t.Fatal("service trust changed on restart", err)
	}
	var dropped atomic.Bool
	var requests atomic.Int64
	var dropReplay atomic.Bool
	issued := make(chan []byte, 1)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.URL.Path == nodeidentity.EnrollPath {
			if dropped.CompareAndSwap(false, true) {
				rec := httptest.NewRecorder()
				restarted.Enroll(s, storage.ErrForbidden).ServeHTTP(rec, r)
				if rec.Code != 200 {
					t.Errorf("first enrollment %d", rec.Code)
				}
				issued <- bytes.Clone(rec.Body.Bytes())
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			if dropReplay.CompareAndSwap(true, false) {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			restarted.Enroll(s, storage.ErrForbidden).ServeHTTP(w, r)
			return
		}
		peer := r.TLS.PeerCertificates[0]
		id, gen, err := s.AuthenticateAgentCertificate(r.Context(), peer.Raw)
		if err != nil || id != "edge" || gen != g {
			w.WriteHeader(403)
			return
		}
		w.WriteHeader(204)
	}))
	srv.TLS = restarted.TLSConfig()
	srv.StartTLS()
	defer srv.Close()
	load := func(dir, ticket string) *nodeidentity.Client {
		c, err := nodeidentity.LoadClient(dir, ticket)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	nodeDir := filepath.Join(dir, "node")
	c := load(nodeDir, ticket)
	addr := srv.Listener.Addr().String()
	// A publicly reachable wrong endpoint never receives the registration secret.
	other, err := nodeidentity.LoadAuthority(filepath.Join(dir, "other-authority"))
	if err != nil {
		t.Fatal(err)
	}
	wrong := load(filepath.Join(dir, "wrong"), other.Invitation(token))
	if err = wrong.EnrollWithRetry(ctx, tunnelClient(t, wrong, addr)); err == nil || requests.Load() != 0 {
		t.Fatal("untrusted service received request")
	}
	if err = c.Enroll(ctx, tunnelClient(t, c, addr)); err == nil {
		t.Fatal("expected response loss")
	}
	competitor := load(filepath.Join(dir, "another-node"), ticket)
	if err = competitor.Enroll(ctx, tunnelClient(t, competitor, addr)); err == nil {
		t.Fatal("different key consumed same ticket")
	}
	c = load(nodeDir, ticket)
	dropReplay.Store(true)
	httpClient := tunnelClient(t, c, addr)
	if err = c.EnrollWithRetry(ctx, httpClient); err != nil {
		t.Fatal(err)
	}
	// The next handshake on the original transport must use the enrolled identity.
	httpClient.CloseIdleConnections()
	c = load(nodeDir, "")
	if c.NeedsEnrollment() || !bytes.Equal(c.TLSConfig().Certificates[0].Certificate[0], <-issued) {
		t.Fatal("saved certificate differs from initial registration")
	}
	probe := func(want int) {
		res, err := httpClient.Get("https://moori.internal/probe")
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("authenticated probe status %d want %d", res.StatusCode, want)
		}
	}
	probe(204)
	httpClient = tunnelClient(t, c, addr)
	probe(204)
	if _, err = s.BindAgentCertificate(ctx, token, []byte("different key"), []byte("different certificate")); err == nil {
		t.Fatal("spent registration secret bound another key")
	}
	if _, _, err = s.IssueAgentCredential(ctx, "edge", time.Hour); err != nil {
		t.Fatal(err)
	}
	probe(403)
}

// Follow the offline CA rotation procedure while retaining the node's ledger
// directory. Both the old server trust and the old node leaf must be fenced.
func TestServiceCARotationAndRePair(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := storage.Open(ctx, filepath.Join(dir, "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	caFile := filepath.Join(dir, "db.authority")
	nodeDir := filepath.Join(dir, "agent.db.identity")
	pair := func(previous *nodeidentity.Client) *nodeidentity.Client {
		a, err := nodeidentity.LoadAuthority(caFile)
		if err != nil {
			t.Fatal(err)
		}
		token, _, err := db.IssueAgentCredential(ctx, "edge", time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		srv := httptest.NewUnstartedServer(a.Enroll(db, storage.ErrForbidden))
		srv.TLS = a.TLSConfig()
		srv.StartTLS()
		defer srv.Close()
		addr := srv.Listener.Addr().String()
		if previous != nil {
			res, err := tunnelClient(t, previous, addr).Get("https://moori.internal/probe")
			if err == nil {
				res.Body.Close()
				t.Fatal("node trusted replacement service before new invitation")
			}
		}
		c, err := nodeidentity.LoadClient(nodeDir, a.Invitation(token))
		if err != nil {
			t.Fatal(err)
		}
		if err = c.Enroll(ctx, tunnelClient(t, c, addr)); err != nil {
			t.Fatal(err)
		}
		return c
	}
	old := pair(nil)
	if err := os.Rename(caFile, caFile+".saved"); err != nil {
		t.Fatal(err)
	}
	fresh := pair(old)
	if _, _, err = db.AuthenticateAgentCertificate(ctx, old.TLSConfig().Certificates[0].Certificate[0]); err == nil {
		t.Fatal("old leaf accepted after re-pair")
	}
	persisted, err := nodeidentity.LoadClient(nodeDir, "")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(persisted.TLSConfig().Certificates[0].Certificate[0], fresh.TLSConfig().Certificates[0].Certificate[0]) {
		t.Fatal("replacement identity lost on restart")
	}
	if id, gen, err := db.AuthenticateAgentCertificate(ctx, persisted.TLSConfig().Certificates[0].Certificate[0]); err != nil || id != "edge" || gen != 2 {
		t.Fatal(id, gen, err)
	}
}
