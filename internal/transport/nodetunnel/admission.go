package nodetunnel

import (
	"context"
	"sync"
	"time"
)

// Control capacity counts distinct nodes and permits one replacement to overlap
// the current connection. Data capacity includes idle HTTP keepalive tunnels.
const (
	maxControls   = 256
	maxData       = 512
	maxPeerData   = 12
	maxHandshakes = 128
)

type peerCount struct{ control, data int }
type peerLimits struct {
	mu             sync.Mutex
	peers          map[string]peerCount
	controls, data int
}

func (q *peerLimits) take(node string, control bool) func() {
	q.mu.Lock()
	defer q.mu.Unlock()
	p := q.peers[node]
	if control {
		if p.control >= 2 || p.control == 0 && q.controls >= maxControls {
			return nil
		}
		if p.control == 0 {
			q.controls++
		}
		p.control++
	} else {
		if p.data >= maxPeerData || q.data >= maxData {
			return nil
		}
		p.data++
		q.data++
	}
	if q.peers == nil {
		q.peers = make(map[string]peerCount)
	}
	q.peers[node] = p
	return func() {
		q.mu.Lock()
		defer q.mu.Unlock()
		p := q.peers[node]
		if control {
			p.control--
			if p.control == 0 {
				q.controls--
			}
		} else {
			p.data--
			q.data--
		}
		if p == (peerCount{}) {
			delete(q.peers, node)
		} else {
			q.peers[node] = p
		}
	}
}

type admissionKey struct{}
type connectionAdmission struct {
	limits           *peerLimits
	releaseHandshake func()
	timer            *time.Timer
	mu               sync.Mutex
	closed           bool
	node             string
	control          bool
	releasePeer      func()
}

// AdmitPaired moves an authenticated tunnel out of the handshake budget.
// Subsequent requests on this TLS connection must use the same node and class.
func AdmitPaired(ctx context.Context, node string, control bool) bool {
	a, ok := ctx.Value(admissionKey{}).(*connectionAdmission)
	if !ok || node == "" {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return false
	}
	if a.releasePeer != nil {
		return a.node == node && a.control == control
	}
	release := a.limits.take(node, control)
	if release == nil {
		return false
	}
	a.releasePeer = release
	a.node, a.control = node, control
	a.timer.Stop()
	a.releaseHandshake()
	return true
}

func (a *connectionAdmission) close() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.closed = true
	a.timer.Stop()
	if a.releasePeer != nil {
		a.releasePeer()
	}
	a.releaseHandshake()
}
