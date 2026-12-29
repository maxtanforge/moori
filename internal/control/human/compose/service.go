package compose

import (
	"context"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/release"
)

// Service is the compose persistence boundary.
type Service interface {
	AdmitConsoleTemplate(ctx context.Context, token, id string, version int64, a storage.Admission, overrides release.TemplateOverrides) (string, error)
	AuthenticateHuman(ctx context.Context, token string) (string, error)
	FindManagedCompose(ctx context.Context, token, agent, name string) (storage.ComposeMaintenanceSource, error)
	ListConsoleTemplates(ctx context.Context, token string) ([]storage.ConsoleTemplate, error)
	PageManagedComposeDeploymentRuns(ctx context.Context, session, agent, name, after string, limit int) (storage.DeploymentRunPage, error)
	PreviewComposeMaintenance(ctx context.Context, token, project, source string, input storage.ComposeMaintenanceInput) (storage.ComposeMaintenancePreview, error)
	PreviewConsoleTemplate(ctx context.Context, token, id string, version int64, project, target string, node *release.NodeIdentity, overrides release.TemplateOverrides) (storage.ConsoleTemplatePreview, error)
	SaveConsoleTemplate(ctx context.Context, token, id string, in storage.ConsoleTemplateInput) (storage.ConsoleTemplate, error)
	SubmitComposeMaintenance(ctx context.Context, token, project, source, id, key string, input storage.ComposeMaintenanceInput) (string, error)
}
