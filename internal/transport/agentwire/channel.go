// Package agentwire provides the authenticated WebSocket transport for Agents.
package agentwire

import (
	"bytes"
	"context"
	"crypto/rand"

	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/version"
)

// SessionHeader identifies a control incarnation inside the authenticated TLS tunnel.
const SessionHeader = "X-Moori-Control-Session"

const (
	capabilityHeader = "X-Moori-Capabilities"
	protocol         = "moori.agent.v1"
	maxFrame         = 1 << 20
	readTimeout      = 45 * time.Second
	writeTimeout     = 10 * time.Second
)

var buildVersion = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$`)

type Peer struct {
	ID         string
	Generation int64
}

type Message struct {
	Kind string          `json:"kind"`
	Body json.RawMessage `json:"body"`
}

type Channel struct {
	sessionID       string
	reportedVersion string
	capabilities    []string
	conn            *websocket.Conn
	writer          sync.Mutex
}

func channel(c *websocket.Conn) *Channel {
	c.SetReadLimit(maxFrame)
	return &Channel{conn: c}
}

func (c *Channel) SessionID() string { return c.sessionID }

func (c *Channel) ReportedVersion() string { return c.reportedVersion }

func (c *Channel) Capabilities() []string { return slices.Clone(c.capabilities) }

func (c *Channel) Close() error { return c.conn.Close() }

// Receive is called from a single reader; heartbeats are ordinary messages.
func (c *Channel) Receive() (Message, error) {
	if err := c.conn.SetReadDeadline(time.Now().Add(readTimeout)); err != nil {
		return Message{}, err
	}
	typ, raw, err := c.conn.ReadMessage()
	if err != nil {
		return Message{}, err
	}
	if typ != websocket.TextMessage {
		return Message{}, errors.New("Agent messages must use text frames")
	}
	var m Message
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return Message{}, err
	}
	if err := dec.Decode(new(json.RawMessage)); err != io.EOF {
		return Message{}, errors.New("expected one Agent message")
	}
	if !m.valid() {
		return Message{}, errors.New("invalid Agent message")
	}
	return m, nil
}

func (m Message) valid() bool { return m.Kind != "" && len(m.Kind) <= 64 && len(m.Body) > 0 }

func (c *Channel) Send(m Message) error {
	if !m.valid() || len(m.Body) > maxFrame {
		return errors.New("invalid or oversized Agent message")
	}
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	if len(data) > maxFrame {
		return errors.New("Agent message exceeds maximum size")
	}
	c.writer.Lock()
	defer c.writer.Unlock()
	if err := c.conn.SetWriteDeadline(time.Now().Add(writeTimeout)); err != nil {
		return err
	}
	return c.conn.WriteMessage(websocket.TextMessage, data)
}

// Handler authenticates each connection before accepting Agent messages.
type Handler struct {
	Authenticate func(*http.Request) (Peer, error)
	Serve        func(context.Context, Peer, *Channel)
}

func (h Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {

	if h.Serve == nil || h.Authenticate == nil {
		http.Error(w, "Agent service unavailable", 503)
		return
	}
	if !slices.Contains(websocket.Subprotocols(r), protocol) {
		http.Error(w, "incompatible Agent protocol major", http.StatusUpgradeRequired)
		return
	}
	if r.Header.Get("Origin") != "" {
		http.Error(w, "unsupported Agent connection", 400)
		return
	}
	ctx := r.Context()
	peer, err := h.Authenticate(r)
	if err != nil || peer.ID == "" || peer.Generation <= 0 {
		http.Error(w, "Agent identity rejected", 401)
		return
	}
	selected, err := nodecaps.Negotiate(strings.Join(r.Header.Values(capabilityHeader), ","))
	if err != nil {
		http.Error(w, "incompatible Agent control protocol or capabilities", http.StatusUpgradeRequired)
		return
	}
	upgrader := websocket.Upgrader{Subprotocols: []string{protocol}, HandshakeTimeout: writeTimeout}
	var random [24]byte
	rand.Read(random[:])
	sessionID := base64.RawURLEncoding.EncodeToString(random[:])
	c, err := upgrader.Upgrade(w, r, http.Header{capabilityHeader: {strings.Join(selected, ",")}, SessionHeader: {sessionID}})
	if err != nil {
		return
	}
	defer c.Close()
	stop := context.AfterFunc(ctx, func() { _ = c.Close() })
	defer stop()
	ch := channel(c)
	ch.sessionID = sessionID
	ch.capabilities = selected
	if value := r.Header.Get("X-Moori-Agent-Version"); buildVersion.MatchString(value) {
		ch.reportedVersion = value
	}
	h.Serve(ctx, peer, ch)
}

func dialChannel(ctx context.Context, d *websocket.Dialer, target string, header http.Header, offered []string) (*Channel, error) {
	header.Set(capabilityHeader, strings.Join(offered, ","))
	if buildVersion.MatchString(version.Version) {
		header.Set("X-Moori-Agent-Version", version.Version)
	}
	c, resp, err := d.DialContext(ctx, target, header)
	if err != nil {
		if resp != nil && resp.Body != nil {
			resp.Body.Close()
		}
		if resp != nil && resp.StatusCode == http.StatusUpgradeRequired {
			return nil, nodecaps.ErrIncompatible
		}
		return nil, err
	}
	if c.Subprotocol() != protocol {
		c.Close()
		return nil, errors.New("control plane did not negotiate the Agent protocol")
	}
	selected, err := nodecaps.Negotiate(strings.Join(resp.Header.Values(capabilityHeader), ","))
	if err != nil || slices.ContainsFunc(selected, func(id string) bool { return !slices.Contains(offered, id) }) {
		c.Close()
		return nil, nodecaps.ErrIncompatible
	}
	sessionID := resp.Header.Get(SessionHeader)
	raw, err := base64.RawURLEncoding.DecodeString(sessionID)
	if err != nil || len(raw) != 24 {
		c.Close()
		return nil, errors.New("invalid Agent control session")
	}
	ch := channel(c)
	ch.sessionID = sessionID
	ch.capabilities = selected
	return ch, nil
}
