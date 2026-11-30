package agentwire

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/gorilla/websocket"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
)

func TestNegotiateOptionalCapabilities(t *testing.T) {
	result := make(chan []string, 1)
	srv := httptest.NewServer(Handler{Authenticate: func(*http.Request) (Peer, error) { return Peer{ID: "edge", Generation: 1}, nil }, Serve: func(_ context.Context, _ Peer, ch *Channel) { result <- ch.Capabilities() }})
	defer srv.Close()
	d := websocket.Dialer{Subprotocols: []string{protocol}}
	target := "ws" + strings.TrimPrefix(srv.URL, "http")
	ch, err := dialChannel(t.Context(), &d, target, http.Header{}, []string{"optional.new/2", nodecaps.Terminal, nodecaps.Control})
	if err != nil {
		t.Fatal(err)
	}
	defer ch.Close()
	want := []string{nodecaps.Control, nodecaps.Terminal}
	if !slices.Equal(ch.Capabilities(), want) || !slices.Equal(<-result, want) {
		t.Fatal("peers did not select the same common versions")
	}
	for _, which := range []struct{ protocol, offer string }{{"moori.agent.v2", nodecaps.Control}, {protocol, "control/2"}, {protocol, "bad header"}} {
		d.Subprotocols = []string{which.protocol}
		c, r, err := d.Dial(target, http.Header{capabilityHeader: {which.offer}})
		if err == nil {
			c.Close()
			t.Fatal("incompatible offer accepted")
		}
		if r == nil || r.StatusCode != http.StatusUpgradeRequired {
			t.Fatalf("incompatible protocol response: %v", r)
		}
		r.Body.Close()
	}
}
