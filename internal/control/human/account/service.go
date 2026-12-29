package account

import (
	"context"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/account/model"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/version"
)

// Repository is the account persistence boundary.
type Repository interface {
	AuthenticateHuman(ctx context.Context, token string) (string, error)
	ChangeHumanAccount(ctx context.Context, token, username, current, replacement string) error
	ChangeHumanPassword(ctx context.Context, user, current, replacement string) error
	CreateManagedHumanUser(ctx context.Context, token, username, password string) (storage.HumanUserIdentity, error)
	HumanPlatformAdmin(ctx context.Context, token string) (bool, error)
	HumanUsername(ctx context.Context, token string) (string, error)
	InitializeAdmin(ctx context.Context, username, password string, ttl time.Duration) (string, error)
	ListHumanUsers(ctx context.Context, token, after string) (storage.CatalogPage[storage.HumanUserSummary], error)
	LoginHuman(ctx context.Context, username, password string, ttl time.Duration) (string, error)
	LogoutHuman(ctx context.Context, token string) error
	ResetManagedHumanPassword(ctx context.Context, token, target, current, replacement string) error
	SetupRequired(ctx context.Context) (bool, error)
}

type Service struct {
	Repository
	localExecution bool
	localMessage   string
}

func (s *Service) session(ctx context.Context, token string) (model.SessionVO, error) {
	id, err := s.AuthenticateHuman(ctx, token)
	if err != nil {
		return model.SessionVO{}, err
	}
	username, err := s.HumanUsername(ctx, token)
	if err != nil {
		return model.SessionVO{}, err
	}
	admin, err := s.HumanPlatformAdmin(ctx, token)
	if err != nil {
		return model.SessionVO{}, err
	}
	return model.SessionVO{ID: id, Username: username, PlatformAdmin: admin, LocalExecution: s.localExecution, LocalMessage: s.localMessage, ServerVersion: version.Version}, nil
}
