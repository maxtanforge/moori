package ci

import (
	"context"
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

// DeploymentService authorizes each operation against its service credential.
type DeploymentService interface {
	AdmitPublishedRelease(context.Context, string, storage.Admission) (string, error)
	ReadServiceDeployment(ctx context.Context, token, id string) (storage.ServiceDeployment, error)
	RequestServiceCancel(ctx context.Context, token, id string) (storage.Cancellation, error)
	RequestServiceRollback(context.Context, string, storage.RollbackRequest) (string, error)
	PublishForService(context.Context, string, storage.Publication) (storage.PublishedRelease, error)
	ReadPublishedRelease(ctx context.Context, token, project, target, id string) (storage.PublishedRelease, error)
}

type ContainerService interface {
	DeclareCI(ctx context.Context, token, key string, d storage.CIDeclaration) (storage.CIDeclarationReceipt, error)
	QueueCIContainerDeploymentWithConfig(ctx context.Context, token, project, target, key, image string, now time.Time, config *nodeops.ContainerReleaseConfig) (nodeops.Operation, error)
	ReadCIContainerDeployment(ctx context.Context, token, id string, now time.Time) (nodeops.Operation, error)
	CancelCIContainerDeployment(ctx context.Context, token, id string, now time.Time) (nodeops.Operation, error)
}

type WebhookService interface {
	QueueContainerWebhook(ctx context.Context, id, token, key, image string, now time.Time) (nodeops.Operation, error)
	ContainerWebhookOperation(ctx context.Context, id, token, operation string, now time.Time) (nodeops.Operation, error)
}
