package nodetunnel

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func parseURL(t *testing.T, s string) *url.URL {
	t.Helper()
	u, err := url.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func innerIdentity(t *testing.T) (*tls.Config, *tls.Config) {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{"control.internal"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(leaf)
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}, &tls.Config{RootCAs: roots, ServerName: "control.internal"}
}
func TestProxyChain(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	innerServer, innerClient := innerIdentity(t)
	mux := http.NewServeMux()
	mux.HandleFunc("/echo", func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || r.TLS.Version != tls.VersionTLS13 || r.Header.Get("Authorization") != "Bearer inner-only" {
			http.Error(w, "bad inner request", 400)
			return
		}
		io.Copy(w, r.Body)
	})
	mux.HandleFunc("/socket", func(w http.ResponseWriter, r *http.Request) {
		ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		typ, b, err := ws.ReadMessage()
		if err == nil {
			ws.WriteMessage(typ, b)
		}
	})
	origin := httptest.NewTLSServer(Handler(ctx, innerServer, mux))
	defer origin.Close()
	var observed atomic.Int32
	proxy := func(target string) *httptest.Server {
		p := httputil.NewSingleHostReverseProxy(parseURL(t, target))
		p.Transport = origin.Client().Transport
		return httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != Path || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
				http.Error(w, "leaked outer metadata", 400)
				return
			}
			observed.Add(1)
			p.ServeHTTP(w, r)
		}))
	}
	first := proxy(origin.URL)
	defer first.Close()
	second := proxy(first.URL)
	defer second.Close()
	endpoint := parseURL(t, second.URL)
	outer := second.Client().Transport.(*http.Transport).TLSClientConfig
	dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
		return DialTLS(ctx, endpoint, outer, innerClient)
	}
	transport := &http.Transport{DialTLSContext: dial}
	defer transport.CloseIdleConnections()
	body := bytes.Repeat([]byte("streamed echo "), 50000)
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://inner/echo", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer inner-only")
	res, err := transport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	echoed, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || !bytes.Equal(echoed, body) {
		t.Fatalf("echo length %d, status %d, error %v", len(echoed), res.StatusCode, err)
	}
	ws, _, err := (&websocket.Dialer{NetDialTLSContext: dial}).DialContext(ctx, "wss://inner/socket", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	if err := ws.WriteMessage(websocket.TextMessage, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	_, msg, err := ws.ReadMessage()
	if err != nil || string(msg) != "hello" {
		t.Fatalf("echo %q, %v", msg, err)
	}
	if observed.Load() != 4 {
		t.Fatalf("saw %d proxy requests", observed.Load())
	}
	// A proxy can terminate outer TLS using its trusted public certificate. If it
	// also terminates the inner handshake, it must prove the private identity.
	attacker := httptest.NewTLSServer(Handler(ctx, second.TLS, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("attacker received an HTTP request") })))
	defer attacker.Close()
	if c, err := DialTLS(ctx, parseURL(t, attacker.URL), outer, innerClient); err == nil {
		c.Close()
		t.Fatal("trusted outer identity substituted for private TLS identity")
	}
}

func TestShutdownClosesHandshake(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	inner, _ := innerIdentity(t)
	returned := make(chan struct{})
	h := Handler(ctx, inner, http.NotFoundHandler())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { defer close(returned); h.ServeHTTP(w, r) }))
	defer srv.Close()
	ws, _, err := (&websocket.Dialer{Subprotocols: []string{protocol}}).Dial("ws"+strings.TrimPrefix(srv.URL, "http")+Path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	cancel()
	select {
	case <-returned:
	case <-time.After(2 * time.Second):
		t.Fatal("shutdown retained outer handler")
	}
}
func TestInvalidMessages(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	certs := httptest.NewTLSServer(http.NotFoundHandler())
	defer certs.Close()
	srv := httptest.NewServer(Handler(ctx, certs.TLS, http.NotFoundHandler()))
	defer srv.Close()
	for _, tc := range []struct{ kind, size int }{{websocket.TextMessage, 8}, {websocket.BinaryMessage, maxMessage + 1}} {
		d := websocket.Dialer{Subprotocols: []string{protocol}}
		ws, _, err := d.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+Path, nil)
		if err != nil {
			t.Fatal(err)
		}
		ws.SetReadDeadline(time.Now().Add(3 * time.Second))
		ws.WriteMessage(tc.kind, bytes.Repeat([]byte{'x'}, tc.size))
		_, _, err = ws.ReadMessage()
		ws.Close()
		if err == nil {
			t.Fatal("invalid message accepted")
		}
		if n, ok := err.(net.Error); ok && n.Timeout() {
			t.Fatal("invalid message left open")
		}
	}
}

func TestIdleUpgradeReleasesHandshake(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	inner, _ := innerIdentity(t)
	returned := make(chan struct{})
	h := Handler(ctx, inner, http.NotFoundHandler())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(returned)
		h.ServeHTTP(w, r)
	}))
	defer srv.Close()
	ws, _, err := (&websocket.Dialer{Subprotocols: []string{protocol}}).Dial("ws"+strings.TrimPrefix(srv.URL, "http")+Path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	select {
	case <-returned:
	case <-time.After(6 * time.Second):
		t.Fatal("idle upgrade retained its handshake slot")
	}
}
