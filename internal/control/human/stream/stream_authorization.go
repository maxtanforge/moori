package stream

import (
	"context"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
)

// adminStreamContext rechecks persisted authority for long-lived requests.
// Platform roles may change through a CLI in another process.
func (h *handler) adminStreamContext(parent context.Context, token string) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(parent)
	go func() {
		const interval = time.Second
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				check, done := context.WithTimeout(ctx, interval)
				granted, err := h.store.HumanPlatformAdmin(check, token)
				done()
				if err != nil || !granted {
					cancel()
					return
				}
			}
		}
	}()
	return ctx, cancel
}

// Local streams are owned by the control process. Remote streams also end
// when their node's current control connection ends.
func (h *handler) nodeStreamContext(ctx context.Context, agent string, generation int64) (context.Context, context.CancelFunc, string, error) {
	if agent == storage.LocalExecutorID {
		return ctx, func() {}, agent, nil
	}
	return h.store.StreamSession(ctx, agent, generation, "")
}
