package agentwire_test

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/maxtanforge/moori/internal/node/execstream"
	"github.com/maxtanforge/moori/internal/node/logstream"
	"github.com/maxtanforge/moori/internal/node/registry"
	"github.com/maxtanforge/moori/internal/node/secrets"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	execwire "github.com/maxtanforge/moori/internal/transport/execstream"
	"github.com/maxtanforge/moori/internal/transport/imagearchive"
	logwire "github.com/maxtanforge/moori/internal/transport/logstream"
	"github.com/maxtanforge/moori/internal/transport/nodetunnel"
)

// Use a cleartext outer gateway to exercise the weakest supported deployment.
// Only the inner origin may receive application paths, data, and the node certificate.
func TestPairedAgentClientsThroughTunnel(t *testing.T) {
	fixture := httptest.NewTLSServer(nil)
	defer fixture.Close()
	roots := x509.NewCertPool()
	roots.AddCert(fixture.Certificate())
	innerTLS := &tls.Config{Certificates: fixture.TLS.Certificates, ClientAuth: tls.RequireAnyClientCert}
	paths := make(chan string, 16)
	var anchor atomic.Value
	mux := http.NewServeMux()
	mux.Handle("/agent/v1/connect", agentwire.Handler{Authenticate: func(r *http.Request) (agentwire.Peer, error) {
		return agentwire.Peer{ID: "node", Generation: 1}, nil
	}, Serve: func(_ context.Context, _ agentwire.Peer, c *agentwire.Channel) {
		anchor.Store(c.SessionID())
		_ = c.Send(agentwire.Message{Kind: "hello", Body: []byte("{}")})
		_, _ = c.Receive()
	}})
	const archiveID = "abcdefabcdefabcdefabcdefabcdefab"
	mux.HandleFunc("/agent/v1/operations/"+archiveID+"/image-archive", func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(r.Body)
		if err != nil || string(b) != "archive" {
			t.Error("archive data missing")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	const digest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	mux.HandleFunc("/agent/v1/executions/id/registry", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Moori-Snapshot-Digest") != digest || r.Header.Get("Accept") != "" {
			t.Error("unexpected registry headers")
		}
		io.WriteString(w, "{}")
	})
	mux.HandleFunc("/agent/v1/executions/id/secrets", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"id":"YQ=="}`)
	})
	const containerID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	var issued atomic.Bool
	logsReceived := make(chan struct{}, 1)
	terminalStarted := make(chan struct{}, 1)
	mux.HandleFunc("/agent/v1/log-stream/next", func(w http.ResponseWriter, r *http.Request) {
		if issued.Swap(true) {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		_ = json.NewEncoder(w).Encode(logwire.Ticket{ID: "ticket", Container: containerID, Tail: 100})
	})
	mux.HandleFunc("/agent/v1/log-stream/ticket", func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(r.Body)
		if err != nil || string(data) != "node log" {
			t.Error("log payload missing")
		}
		w.WriteHeader(http.StatusNoContent)
		logsReceived <- struct{}{}
	})
	mux.HandleFunc("/agent/v1/exec-stream", func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		ws, err := up.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(5 * time.Second))
		if err = ws.WriteJSON(execwire.OpenParams{Container: containerID}); err != nil {
			t.Error(err)
			return
		}
		var ack execwire.Ack
		if err = ws.ReadJSON(&ack); err != nil || ack.Error != "test terminal" {
			t.Errorf("terminal handshake %v, %v", ack, err)
			return
		}
		terminalStarted <- struct{}{}
	})

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	tunnel := nodetunnel.Handler(ctx, innerTLS, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || r.TLS.Version != tls.VersionTLS13 || len(r.TLS.PeerCertificates) != 1 || r.Host != "moori.internal" || r.Header.Get("Authorization") != "" {
			t.Error("invalid inner request identity")
		}
		if r.URL.Path == "/agent/v1/exec-stream" || strings.HasPrefix(r.URL.Path, "/agent/v1/log-stream/") {
			if sessionID := r.Header.Get(agentwire.SessionHeader); sessionID == "" || sessionID != anchor.Load() {
				t.Error("relay did not use the control session")
			}
		} else if r.Header.Get(agentwire.SessionHeader) != "" {
			t.Error("durable operation depended on an ephemeral session")
		}
		paths <- r.URL.Path
		mux.ServeHTTP(w, r)
	}))
	outer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != nodetunnel.Path || r.Header.Get(agentwire.SessionHeader) != "" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Moori-Snapshot-Digest") != "" {
			t.Error("gateway received application metadata")
		}
		tunnel.ServeHTTP(w, r)
	}))
	defer outer.Close()
	endpoint, err := url.Parse(outer.URL)
	if err != nil {
		t.Fatal(err)
	}
	dial := agentwire.TunnelDial(func(ctx context.Context) (net.Conn, error) {
		return nodetunnel.DialTLS(ctx, endpoint, nil, &tls.Config{RootCAs: roots, ServerName: "127.0.0.1", Certificates: fixture.TLS.Certificates})
	})
	control, err := dial.Control(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, err = control.Receive()
	defer control.Close()
	if err != nil {
		t.Fatal(err)
	}
	reg := registry.NewTunnelClient(dial)
	defer reg.Close()
	if _, err = reg.Fetch(ctx, "id", digest); err != nil {
		t.Fatal(err)
	}
	sec := secrets.NewTunnelClient(dial)
	defer sec.Close()
	if _, err = sec.Fetch(ctx, "id", digest); err != nil {
		t.Fatal(err)
	}
	archives := imagearchive.NewTunnelClient(dial)
	defer archives.Close()
	if err = archives.Send(ctx, archiveID, io.NopCloser(strings.NewReader("archive"))); err != nil {
		t.Fatal(err)
	}
	logs := logstream.NewTunnelClient(dial, control.SessionID())
	defer logs.Close()
	finished := make(chan struct{}, 2)
	go func() {
		defer func() { finished <- struct{}{} }()
		_ = logs.Run(ctx, func(context.Context, string, int, bool, bool) (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader("node log")), nil
		})
	}()
	go func() {
		defer func() { finished <- struct{}{} }()
		_ = execstream.NewTunnelClient(dial, control.SessionID()).Run(ctx, func(context.Context, string, int, int) (execstream.Session, error) {
			return nil, errors.New("test terminal")
		})
	}()
	defer func() { cancel(); <-finished; <-finished }()
	seen := map[string]bool{}
	for len(seen) < 7 {
		select {
		case path := <-paths:
			seen[path] = true
		case <-ctx.Done():
			t.Fatalf("missing Agent requests: received %v", seen)
		}
	}
	for _, done := range []chan struct{}{terminalStarted, logsReceived} {
		select {
		case <-done:
		case <-ctx.Done():
			t.Fatal("tunneled stream failed")
		}
	}
}

func TestTunnelClientsRejectUntrustedDestinations(t *testing.T) {
	var dial agentwire.TunnelDial = func(context.Context) (net.Conn, error) { t.Fatal("unexpected dial"); return nil, nil }
	client := dial.HTTP(time.Second, time.Second)
	for _, target := range []string{"http://moori.internal/", "https://other.invalid/", "https://moori.internal:444/"} {
		if _, err := client.Get(target); err == nil {
			t.Errorf("destination accepted %s", target)
		}
	}
}
