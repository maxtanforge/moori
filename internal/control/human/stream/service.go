package stream

import (
	"context"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

// Service is the stream persistence boundary.
type Service interface {
	AddPlatformAudit(ctx context.Context, action, actor, subject, detail string) error
	AuthenticateHuman(ctx context.Context, token string) (string, error)
	HumanImageTransfer(ctx context.Context, token, agent, id string, now time.Time) (nodeops.Action, error)
	HumanPlatformAdmin(ctx context.Context, token string) (bool, error)
	RequireNodeCapability(ctx context.Context, agent string, generation int64, required string) error
	StreamSession(ctx context.Context, agent string, generation int64, id string) (context.Context, context.CancelFunc, string, error)
	ValidateAgent(ctx context.Context, id string, generation int64) error
}
