// Package dispatchtest creates real paired Agent connections for handler tests.
package dispatchtest

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
	"github.com/maxtanforge/moori/internal/transport/nodetunnel"
)

type Server struct {
	authority *nodeidentity.Authority
	public    *url.URL
}

func New(t *testing.T, store *storage.Store, handler http.Handler) *Server {
	t.Helper()
	authority, err := nodeidentity.LoadAuthority(filepath.Join(t.TempDir(), "authority"))
	if err != nil {
		t.Fatal(err)
	}
	inner := http.NewServeMux()
	inner.Handle("POST "+nodeidentity.EnrollPath, authority.Enroll(store, storage.ErrForbidden))
	inner.Handle("/", dispatch.RequirePairedNode(store, handler))
	service := httptest.NewServer(nodetunnel.Handler(t.Context(), authority.TLSConfig(), inner))
	t.Cleanup(service.Close)
	address, err := url.Parse(service.URL)
	if err != nil {
		t.Fatal(err)
	}
	return &Server{authority, address}
}

func (s *Server) Pair(t *testing.T, token string) agentwire.TunnelDial {
	t.Helper()
	id, err := nodeidentity.LoadClient(t.TempDir(), s.authority.Invitation(token))
	if err != nil {
		t.Fatal(err)
	}
	var dial agentwire.TunnelDial = func(ctx context.Context) (net.Conn, error) {
		return nodetunnel.DialTLS(ctx, s.public, nil, id.TLSConfig())
	}
	client := dial.HTTP(5*time.Second, 5*time.Second)
	defer client.CloseIdleConnections()
	if err := id.Enroll(t.Context(), client); err != nil {
		t.Fatal(err)
	}
	return dial
}

// Connect waits for a control heartbeat so secondary requests can immediately
// attach to the registered control session.
func Connect(t *testing.T, dial agentwire.TunnelDial) *agentwire.Channel {
	t.Helper()
	ch, err := dial.Control(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ch.Close() })
	beat, err := agentwire.Encode(agentwire.KindHeartbeat, struct{}{})
	if err == nil {
		err = ch.Send(beat)
	}
	if err == nil {
		_, err = ch.Receive()
	}
	if err != nil {
		t.Fatal(err)
	}
	return ch
}
