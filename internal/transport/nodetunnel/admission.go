package nodetunnel

import (
	"context"
	"errors"
	"log/slog"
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

var (
	ErrCapacity      = errors.New("paired tunnel capacity reached")
	ErrInvalidTunnel = errors.New("invalid paired tunnel")
)

// One summary per active minute, regardless of the number or source of events.
type admissionPressure struct {
	mu     sync.Mutex
	counts [4]uint64
}
type pressureEvent int

const (
	handshakeFull pressureEvent = iota
	pairedFull
	tlsTimeout
	bootstrapTimeout
)

func (p *admissionPressure) record(event pressureEvent) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.counts == [4]uint64{} {
		time.AfterFunc(time.Minute, p.report)
	}
	p.counts[event]++
}

func (p *admissionPressure) report() {
	p.mu.Lock()
	counts := p.counts
	p.counts = [4]uint64{}
	p.mu.Unlock()
	slog.Warn("node tunnel admission", "handshake_capacity_rejections", counts[handshakeFull],
		"paired_capacity_rejections", counts[pairedFull], "tls_timeouts", counts[tlsTimeout],
		"bootstrap_timeouts", counts[bootstrapTimeout])
}

type peerCount struct{ control, data int }
type peerLimits struct {
	mu             sync.Mutex
	peers          map[string]peerCount
	pressure       admissionPressure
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
func AdmitPaired(ctx context.Context, node string, control bool) error {
	a, ok := ctx.Value(admissionKey{}).(*connectionAdmission)
	if !ok || node == "" {
		return ErrInvalidTunnel
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return ErrInvalidTunnel
	}
	if a.releasePeer != nil {
		if a.node != node || a.control != control {
			return ErrInvalidTunnel
		}
		return nil
	}
	release := a.limits.take(node, control)
	if release == nil {
		a.limits.pressure.record(pairedFull)
		return ErrCapacity
	}
	// A fired callback may still be waiting for this lock.
	if !a.timer.Stop() {
		release()
		return ErrInvalidTunnel
	}
	a.releasePeer = release
	a.node, a.control = node, control
	a.releaseHandshake()
	return nil
}

func (a *connectionAdmission) expire(closeStream func()) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed || a.releasePeer != nil {
		return
	}
	a.closed = true
	a.limits.pressure.record(bootstrapTimeout)
	closeStream()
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
