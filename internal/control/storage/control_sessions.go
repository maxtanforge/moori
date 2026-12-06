package storage

import "context"

type controlPeer struct {
	agent      string
	generation int64
}

type liveControl struct {
	id     string
	ctx    context.Context
	cancel context.CancelFunc
}

// OpenControlSession installs the authenticated primary control connection. Its parent
// owns generation revocation. A superseded connection cannot unregister its successor.
func (s *Store) OpenControlSession(ctx context.Context, agent string, generation int64, id string) (context.Context, context.CancelFunc) {
	live, cancel := context.WithCancel(ctx)
	key := controlPeer{agent, generation}
	current := &liveControl{id, live, cancel}
	s.agentSessionsMu.Lock()
	if live.Err() == nil {
		if s.controlSessions == nil {
			s.controlSessions = make(map[controlPeer]*liveControl)
		}
		if old := s.controlSessions[key]; old != nil {
			old.cancel()
		}
		s.controlSessions[key] = current
	}
	s.agentSessionsMu.Unlock()
	return live, func() {
		s.agentSessionsMu.Lock()
		if s.controlSessions[key] == current {
			delete(s.controlSessions, key)
		}
		cancel()
		s.agentSessionsMu.Unlock()
	}
}

// StreamSession binds the request to both its caller and one control connection.
// A browser selects the current connection. A paired relay supplies the ID it
// received from its own primary channel. Only primary channels can replace it.
func (s *Store) StreamSession(ctx context.Context, agent string, generation int64, id string) (context.Context, context.CancelFunc, string, error) {
	s.agentSessionsMu.Lock()
	defer s.agentSessionsMu.Unlock()
	anchor := s.controlSessions[controlPeer{agent, generation}]
	if anchor == nil || anchor.ctx.Err() != nil || ctx.Err() != nil || id != "" && id != anchor.id {
		return nil, nil, "", ErrConflict
	}
	live, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(anchor.ctx, cancel)
	return live, func() { stop(); cancel() }, anchor.id, nil
}
