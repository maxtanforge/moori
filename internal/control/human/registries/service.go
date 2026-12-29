package registries

import (
	"context"

	"github.com/maxtanforge/moori/internal/control/human/registries/model"
	"github.com/maxtanforge/moori/internal/control/storage"
)

// Repository persists registry metadata, encrypted credentials and bindings.
type Repository interface {
	CreateHumanRegistry(ctx context.Context, session string, key storage.SecretKey, in storage.RegistryInput) (storage.Registry, error)
	ListHumanRegistries(ctx context.Context, session, after string) (storage.CatalogPage[storage.Registry], error)
	RotateHumanRegistryCredential(ctx context.Context, session string, key storage.SecretKey, id, username, password string) error
	SetHumanRegistryBinding(ctx context.Context, session, id string, binding storage.RegistryBinding, enabled bool) error
	SetHumanRegistryEnabled(ctx context.Context, session, id string, enabled bool) error
	UpdateHumanRegistry(ctx context.Context, session, id string, in storage.RegistryInput) error
}

type Service struct {
	Repository
	key storage.SecretKey
}

func (s *Service) list(ctx context.Context, session, after string) (model.ListVO, error) {
	page, err := s.ListHumanRegistries(ctx, session, after)
	return model.ListVO{CatalogPage: page, CredentialsAvailable: s.key != (storage.SecretKey{})}, err
}

func (s *Service) create(ctx context.Context, session string, input model.CreateReq) (storage.Registry, error) {
	return s.CreateHumanRegistry(ctx, session, s.key, storage.RegistryInput{
		Name: input.Name, Host: input.Host, RepositoryPrefix: input.RepositoryPrefix,
		Username: input.Username, Password: input.Password,
	})
}

func (s *Service) rotate(ctx context.Context, session, id string, input model.CredentialReq) error {
	return s.RotateHumanRegistryCredential(ctx, session, s.key, id, input.Username, input.Password)
}
