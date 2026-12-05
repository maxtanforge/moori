// Package nodetunnel carries an end-to-end TLS session over a binary WebSocket.
// Each WebSocket is an independent, ordered byte stream.
package nodetunnel

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	Path               = "/api/agent/v1/tunnel"
	LegacyPath         = "/agent/v1/tunnel"
	protocol           = "moori.tunnel.v1"
	maxMessage         = 64 << 10
	clientHelloTimeout = 3 * time.Second
	handshakeTimeout   = 10 * time.Second
	writeTimeout       = 30 * time.Second
)

func tls13(cfg *tls.Config) *tls.Config {
	c := cfg.Clone()
	c.MinVersion = tls.VersionTLS13
	c.NextProtos = []string{"http/1.1"}
	return c
}

// DialTLS negotiates the outer WebSocket then verifies the inner TLS peer.
// The dial context bounds setup. The returned connection is owned by the caller.
func DialTLS(ctx context.Context, externalURL *url.URL, outerTLS, innerTLS *tls.Config) (net.Conn, error) {
	if externalURL == nil || externalURL.Hostname() == "" || externalURL.User != nil || externalURL.Opaque != "" || externalURL.RawQuery != "" || externalURL.ForceQuery || externalURL.Fragment != "" {
		return nil, errors.New("invalid public tunnel URL")
	}
	if innerTLS == nil || innerTLS.InsecureSkipVerify || outerTLS != nil && outerTLS.InsecureSkipVerify {
		return nil, errors.New("verified tunnel TLS configuration required")
	}
	target := *externalURL
	if target.Path == "" {
		target.Path = Path
	}
	switch externalURL.Scheme {
	case "ws", "http":
		target.Scheme = "ws"
	case "wss", "https":
		target.Scheme = "wss"
	default:
		return nil, errors.New("unsupported tunnel URL scheme")
	}
	cfg := tls13(innerTLS)
	if cfg.ServerName == "" {
		cfg.ServerName = externalURL.Hostname()
	}
	if outerTLS != nil {
		outerTLS = outerTLS.Clone()
		// Client identities belong to the end-to-end TLS session.
		outerTLS.Certificates = nil
		outerTLS.GetClientCertificate = nil
		outerTLS.NextProtos = []string{"http/1.1"}
	}
	dialer := websocket.Dialer{HandshakeTimeout: handshakeTimeout, TLSClientConfig: outerTLS, Subprotocols: []string{protocol}, Proxy: http.ProxyFromEnvironment}
	setup, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	ws, resp, err := dialer.DialContext(setup, target.String(), nil)
	if err != nil {
		if resp != nil && resp.Body != nil {
			resp.Body.Close()
		}
		if resp != nil {
			return nil, gatewayStatus(resp.StatusCode)
		}
		return nil, err
	}
	if ws.Subprotocol() != protocol {
		ws.Close()
		return nil, errors.New("tunnel subprotocol was not negotiated")
	}
	stream := newStream(ws)
	secured := tls.Client(stream, cfg)
	if err := secured.HandshakeContext(setup); err != nil {
		stream.Close()
		return nil, err
	}
	return secured, nil
}

type gatewayStatus int

func (s gatewayStatus) Error() string   { return fmt.Sprintf("tunnel gateway returned HTTP %d", s) }
func (s gatewayStatus) Retryable() bool { return s >= 500 || s == 408 || s == 429 }

// Handler upgrades an outer request and serves next over a fresh TLS connection.
// Cancellation closes normal and hijacked inner connections.
func Handler(ctx context.Context, innerTLS *tls.Config, next http.Handler) http.Handler {
	slots := make(chan struct{}, maxHandshakes)
	var limits peerLimits
	upgrader := websocket.Upgrader{HandshakeTimeout: handshakeTimeout, Subprotocols: []string{protocol}}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if innerTLS == nil || next == nil || ctx.Err() != nil {
			http.Error(w, "tunnel unavailable", 503)
			return
		}
		if (r.URL.Path != Path && r.URL.Path != LegacyPath) || r.Method != "GET" || r.URL.RawQuery != "" || r.Header.Get("Origin") != "" || !slices.Contains(websocket.Subprotocols(r), protocol) {
			http.Error(w, "unsupported tunnel request", 400)
			return
		}
		select {
		case slots <- struct{}{}:
		default:
			limits.pressure.record(handshakeFull)
			http.Error(w, "tunnel capacity reached", 503)
			return
		}
		releaseHandshake := sync.OnceFunc(func() { <-slots })
		defer releaseHandshake()
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		stream := newStream(ws)
		closeStream := func() { ws.Close(); stream.Close() }
		defer closeStream()
		stop := context.AfterFunc(ctx, closeStream)
		defer stop()
		start := time.Now()
		secure, err := serverHandshake(ctx, stream, innerTLS, start)
		if err != nil {
			var timeout net.Error
			if errors.As(err, &timeout) && timeout.Timeout() {
				limits.pressure.record(tlsTimeout)
			}
			return
		}
		admission := &connectionAdmission{limits: &limits, releaseHandshake: releaseHandshake}
		// Bound the whole bootstrap exchange, including rejected requests with unfinished bodies.
		admission.timer = time.AfterFunc(time.Until(start.Add(2*handshakeTimeout)), func() { admission.expire(closeStream) })
		defer admission.close()
		tunnelCtx := context.WithValue(ctx, admissionKey{}, admission)
		listener := &singleListener{conn: secure, done: stream.done, addr: stream.LocalAddr()}
		server := &http.Server{Handler: next, ReadHeaderTimeout: handshakeTimeout, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 64 << 10, BaseContext: func(net.Listener) context.Context { return tunnelCtx }}
		// Serve recognizes *tls.Conn, populates Request.TLS and supports HTTP/1.1 hijacking.
		_ = server.Serve(listener)
	})
}

// A complete ClientHello earns the remainder of the TLS handshake budget.
func serverHandshake(ctx context.Context, stream net.Conn, cfg *tls.Config, start time.Time) (*tls.Conn, error) {
	cfg = tls13(cfg)
	getConfig := cfg.GetConfigForClient
	cfg.GetConfigForClient = func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
		if err := stream.SetDeadline(start.Add(handshakeTimeout)); err != nil {
			return nil, err
		}
		if getConfig != nil {
			return getConfig(hello)
		}
		return nil, nil
	}
	if err := stream.SetDeadline(start.Add(clientHelloTimeout)); err != nil {
		return nil, err
	}
	secure := tls.Server(stream, cfg)
	if err := secure.HandshakeContext(ctx); err != nil {
		return nil, err
	}
	return secure, stream.SetDeadline(time.Time{})
}

// A pipe supplies interruptible deadlines, including net/http's temporary
// deadline to stop its background read before hijacking. A timed-out Gorilla
// read would permanently corrupt the WebSocket reader.
type streamConn struct {
	net.Conn
	local, remote net.Addr
	done          chan struct{}
	once          sync.Once
}

func (s *streamConn) LocalAddr() net.Addr  { return s.local }
func (s *streamConn) RemoteAddr() net.Addr { return s.remote }
func (s *streamConn) Close() error {
	err := s.Conn.Close()
	s.once.Do(func() { close(s.done) })
	return err
}

func newStream(ws *websocket.Conn) *streamConn {
	app, pump := net.Pipe()
	s := &streamConn{Conn: app, local: ws.LocalAddr(), remote: ws.RemoteAddr(), done: make(chan struct{})}
	ws.SetReadLimit(maxMessage)
	go func() {
		defer pump.Close()
		buf := make([]byte, 16<<10)
		for {
			kind, reader, err := ws.NextReader()
			if err != nil || kind != websocket.BinaryMessage {
				return
			}
			if _, err := io.CopyBuffer(pump, reader, buf); err != nil {
				return
			}
		}
	}()
	go func() {
		defer ws.Close()
		defer pump.Close()
		buf := make([]byte, 32<<10)
		for {
			n, err := pump.Read(buf)
			if err != nil {
				return
			}
			ws.SetWriteDeadline(time.Now().Add(writeTimeout))
			if err := ws.WriteMessage(websocket.BinaryMessage, buf[:n]); err != nil {
				return
			}
		}
	}()
	return s
}

// The second Accept waits for the connection's owner (including a hijacking
// handler) to close it, keeping the outer handler alive throughout the session.
type singleListener struct {
	conn net.Conn
	done <-chan struct{}
	addr net.Addr
}

func (l *singleListener) Accept() (net.Conn, error) {
	if l.conn != nil {
		c := l.conn
		l.conn = nil
		return c, nil
	}
	<-l.done
	return nil, net.ErrClosed
}
func (l *singleListener) Addr() net.Addr { return l.addr }
func (l *singleListener) Close() error   { return nil }
