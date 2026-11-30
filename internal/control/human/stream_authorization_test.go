package human

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/maxtanforge/moori/internal/control/dispatch/dispatchtest"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/execstream"
)

type idleTerminal struct {
	*io.PipeReader
	closed chan struct{}
}

func (t idleTerminal) Write(p []byte) (int, error)          { return len(p), nil }
func (t idleTerminal) Close() error                         { close(t.closed); return t.PipeReader.Close() }
func (idleTerminal) Resize(context.Context, int, int) error { return nil }
func (idleTerminal) ExitCode(context.Context) int           { return 0 }

func TestBrowserTerminalLosesAuthorization(t *testing.T) {
	for _, reason := range []string{"logout", "expiry", "demotion"} {
		t.Run(reason, func(t *testing.T) {
			reader, writer := io.Pipe()
			defer writer.Close()
			closed := make(chan struct{})
			server, store, cookie, _, _, _ := terminalServer(t, func(context.Context, string, int, int) (execstream.Terminal, error) {
				return idleTerminal{reader, closed}, nil
			})
			token := cookie.Value
			if reason == "expiry" {
				var err error
				token, err = store.LoginHuman(t.Context(), "admin", "admin test password", 1500*time.Millisecond)
				if err != nil {
					t.Fatal(err)
				}
			}
			d := websocket.Dialer{TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
			target := "wss" + strings.TrimPrefix(server.URL, "https") + "/api/v1/nodes/@local/containers/" + terminalContainer + "/terminal?generation=1"
			ws, _, err := d.Dial(target, http.Header{"Cookie": {cookie.Name + "=" + token}})
			if err != nil {
				t.Fatal(err)
			}
			defer ws.Close()
			ws.SetReadDeadline(time.Now().Add(5 * time.Second))
			_, msg, err := ws.ReadMessage()
			if err != nil || string(msg) != `{"ready":true}` {
				t.Fatalf("open: %s, %v", msg, err)
			}
			switch reason {
			case "logout":
				err = store.LogoutHuman(t.Context(), token)
			case "demotion":
				err = store.SetPlatformAdmin(t.Context(), "admin", false)
			}
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-closed:
			case <-time.After(4 * time.Second):
				t.Fatal("underlying terminal remained open")
			}
			if _, _, err := ws.ReadMessage(); err == nil {
				t.Fatal("browser remained connected")
			}
		})
	}
}

// An open browser terminal cannot migrate to a new control connection, even
// when the reconnecting node still owns the same certificate.
func TestBrowserTerminalClosesOnNodeReconnect(t *testing.T) {
	server, _, cookie, _, agent, generation := terminalServer(t)
	d := websocket.Dialer{TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
	endpoint := "wss" + strings.TrimPrefix(server.URL, "https") + "/api/v1/nodes/remote/containers/" + terminalContainer + "/terminal?generation=" + itoa(generation)
	browser, _, err := d.Dial(endpoint, http.Header{"Cookie": {cookie.Name + "=" + cookie.Value}})
	if err != nil {
		t.Fatal(err)
	}
	defer browser.Close()
	relayDialer := agent.WebSocket(5 * time.Second)
	relay, _, err := relayDialer.Dial("wss://moori.internal/agent/v1/exec-stream", http.Header{agentwire.SessionHeader: {agent.sessionID}})
	if err != nil {
		t.Fatal(err)
	}
	defer relay.Close()
	relay.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, _, err := relay.ReadMessage(); err != nil {
		t.Fatal(err)
	}
	if err := relay.WriteJSON(map[string]bool{"ok": true}); err != nil {
		t.Fatal(err)
	}
	browser.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, data, err := browser.ReadMessage(); err != nil || string(data) != `{"ready":true}` {
		t.Fatalf("terminal acknowledgement %s: %v", data, err)
	}
	dispatchtest.Connect(t, agent.TunnelDial)
	for _, socket := range []*websocket.Conn{browser, relay} {
		socket.SetReadDeadline(time.Now().Add(3 * time.Second))
		_, _, err := socket.ReadMessage()
		var timeout net.Error
		if err == nil || errors.As(err, &timeout) && timeout.Timeout() {
			t.Fatalf("expected disconnect on node reconnect, got %v", err)
		}
	}
}
