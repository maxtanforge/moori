package webhook

import (
	"context"

	"github.com/maxtanforge/moori/internal/control/storage"
)

// Service is the webhook persistence boundary.
type Service interface {
	CreateContainerWebhook(ctx context.Context, session string, binding storage.ContainerWebhookBinding) (storage.ContainerWebhookAccess, error)
	ListContainerWebhooks(ctx context.Context, session, after string) (storage.CatalogPage[storage.ContainerWebhook], error)
	RevokeContainerWebhook(ctx context.Context, session, id string) error
}
