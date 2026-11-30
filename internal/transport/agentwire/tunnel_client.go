package agentwire

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"time"

	"github.com/gorilla/websocket"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
)

// TunnelDial opens a fresh TLS connection to the paired origin through the configured gateway.
type TunnelDial func(context.Context) (net.Conn, error)

const originHost = "moori.internal"

func (d TunnelDial) Endpoint() url.URL { return url.URL{Scheme: "https", Host: originHost} }

func (d TunnelDial) dialTLS(ctx context.Context, network, addr string) (net.Conn, error) {
	if d == nil || network != "tcp" || addr != originHost+":443" {
		return nil, errors.New("invalid Agent tunnel destination")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	return d(ctx)
}

func rejectPlain(context.Context, string, string) (net.Conn, error) {
	return nil, errors.New("Agent tunnel requires inner TLS")
}

func (d TunnelDial) HTTP(timeout, headerTimeout time.Duration) *http.Client {
	return &http.Client{
		Transport:     &http.Transport{DialTLSContext: d.dialTLS, DialContext: rejectPlain, ResponseHeaderTimeout: headerTimeout, IdleConnTimeout: 90 * time.Second},
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (d TunnelDial) WebSocket(timeout time.Duration) websocket.Dialer {
	return websocket.Dialer{NetDialTLSContext: d.dialTLS, NetDialContext: rejectPlain, HandshakeTimeout: timeout}
}

func (d TunnelDial) Control(ctx context.Context) (*Channel, error) {
	return d.ControlWithCapabilities(ctx, nodecaps.Supported())
}

func (d TunnelDial) ControlWithCapabilities(ctx context.Context, capabilities []string) (*Channel, error) {
	dialer := d.WebSocket(writeTimeout)
	dialer.Subprotocols = []string{protocol}
	return dialChannel(ctx, &dialer, "wss://"+originHost+"/agent/v1/connect", http.Header{}, capabilities)
}
