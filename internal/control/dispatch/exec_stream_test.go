package dispatch_test

import (
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/dispatch/dispatchtest"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/execstream"
)

// The relay endpoint rejects unverified transports, unknown credentials and
// browser-style connections before any terminal session is bridged.
func TestExecStreamEndpointGuards(t *testing.T) {
	ctx := t.Context()
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	token, generation, err := store.IssueAgentCredential(ctx, "remote", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	broker := new(execstream.Broker)
	mux := http.NewServeMux()
	mux.Handle("GET /agent/v1/exec-stream", dispatch.ExecStreamEndpoint(store, broker))
	tlsServer := httptest.NewTLSServer(mux)
	defer tlsServer.Close()
	plain := httptest.NewServer(mux)
	defer plain.Close()

	dial := func(server *httptest.Server, headers http.Header) error {
		t.Helper()
		dialer := websocket.Dialer{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, HandshakeTimeout: 5 * time.Second}
		scheme, rest := "wss", strings.TrimPrefix(server.URL, "https")
		if strings.HasPrefix(server.URL, "http://") {
			scheme, rest = "ws", strings.TrimPrefix(server.URL, "http")
		}
		conn, reply, err := dialer.Dial(scheme+rest+"/agent/v1/exec-stream", headers)
		if err == nil {
			_ = conn.Close()
		} else if reply != nil && reply.Body != nil {
			reply.Body.Close()
		}
		return err
	}

	if err := dial(plain, http.Header{"Authorization": {"Bearer " + token}}); err == nil || !strings.Contains(err.Error(), "bad handshake") {
		t.Fatalf("plain HTTP dial: %v", err)
	}
	if err := dial(tlsServer, nil); err == nil || !strings.Contains(err.Error(), "bad handshake") {
		t.Fatalf("anonymous dial: %v", err)
	}
	if err := dial(tlsServer, http.Header{"Authorization": {"Bearer wrong"}, "Origin": {"https://control"}}); err == nil || !strings.Contains(err.Error(), "bad handshake") {
		t.Fatalf("browser-style dial: %v", err)
	}

	// A connected relay must lose its idle socket and its ability to
	// reconnect when the administrator deletes this node.
	mux.Handle("GET /agent/v1/connect", dispatch.Endpoint(ctx, store, dispatch.EndpointOptions{}))
	paired := dispatchtest.New(t, store, mux).Pair(t, token)
	sessionID := dispatchtest.Connect(t, paired).SessionID()
	header := http.Header{agentwire.SessionHeader: {sessionID}}
	dialer := paired.WebSocket(5 * time.Second)
	for _, invalid := range []http.Header{nil, {agentwire.SessionHeader: {"stale-session"}}} {
		if c, _, err := dialer.Dial("wss://moori.internal/agent/v1/exec-stream", invalid); err == nil {
			c.Close()
			t.Fatal("accepted stale or missing control session")
		}
	}
	conn, _, err := dialer.Dial("wss://moori.internal/agent/v1/exec-stream", header)
	if err != nil {
		t.Fatalf("authenticated dial: %v", err)
	}
	defer conn.Close()
	// A replacement control connection fences the previous incarnation, even
	// when both use the same valid certificate and generation.
	replacement := dispatchtest.Connect(t, paired)
	requireDisconnected(t, conn)
	if c, _, err := dialer.Dial("wss://moori.internal/agent/v1/exec-stream", header); err == nil {
		c.Close()
		t.Fatal("replaced control session admitted another relay")
	}
	header.Set(agentwire.SessionHeader, replacement.SessionID())
	conn, _, err = dialer.Dial("wss://moori.internal/agent/v1/exec-stream", header)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	session, err := store.InitializeAdmin(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteHumanAgent(ctx, session, "remote", generation); err != nil {
		t.Fatal(err)
	}
	requireDisconnected(t, conn)
	if _, _, err := dialer.Dial("wss://moori.internal/agent/v1/exec-stream", header); err == nil {
		t.Fatal("deleted node reconnected with original certificate")
	}
}

func requireDisconnected(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, _, err := conn.ReadMessage()
	var timeout net.Error
	if err == nil || errors.As(err, &timeout) && timeout.Timeout() {
		t.Fatalf("expected immediate relay disconnect, got %v", err)
	}
}
