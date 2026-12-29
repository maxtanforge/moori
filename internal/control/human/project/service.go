package project

import (
	"context"
	"crypto/rand"
	"errors"
	"time"

	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
)

// Repository is the project persistence boundary.
type Repository interface {
	AdmitHumanRelease(ctx context.Context, token string, a storage.Admission) (string, error)
	AuthenticateHuman(ctx context.Context, token string) (string, error)
	ListHumanCatalog(ctx context.Context, token, project, kind, target, after string) (storage.CatalogPage[storage.CatalogItem], error)
	ListHumanProjects(ctx context.Context, token, after string) (storage.CatalogPage[storage.ProjectSummary], error)
	ListProjectMembers(ctx context.Context, token, project, after string) (storage.ProjectMemberPage, error)
	ProvisionHumanTarget(ctx context.Context, session string, in storage.TargetSetup) error
	ReadHumanDeployment(ctx context.Context, token, project, id string) (storage.DeploymentDetails, error)
	ReadHumanTargetAgent(ctx context.Context, token, project, target string) (string, int64, error)
	ReadProjectAudit(ctx context.Context, token, project string, after int64) (storage.ProjectAuditPage, error)
	ReadProjectAuditBefore(ctx context.Context, token, project string, before int64) (storage.ProjectAuditPage, error)
	RequestHumanCancel(ctx context.Context, token, project, id, note string) (storage.Cancellation, error)
	RequestHumanRollback(ctx context.Context, token, project string, r storage.RollbackRequest) (string, error)
	SetProjectMember(ctx context.Context, token, project, username, role string) error
}

type Service struct {
	Repository
	health         *observability.Store
	localExecution bool
}

var (
	errLocalDisabled      = errors.New("local execution is disabled")
	errMetricsUnavailable = errors.New("host metrics are disabled or unavailable")
)

func (s *Service) provision(ctx context.Context, session string, setup storage.TargetSetup) error {
	if setup.Local && !s.localExecution {
		return errLocalDisabled
	}
	return s.ProvisionHumanTarget(ctx, session, setup)
}

func (s *Service) deploy(ctx context.Context, session, project, key, target, release string) (string, error) {
	return s.AdmitHumanRelease(ctx, session, storage.Admission{
		ID: "dep-" + rand.Text(), Key: key, Project: project, Target: target, Release: release,
	})
}

func (s *Service) rollback(ctx context.Context, session, project, key, source, note string) (string, error) {
	return s.RequestHumanRollback(ctx, session, project, storage.RollbackRequest{
		ID: "dep-" + rand.Text(), Key: key, Source: source, Note: note,
	})
}

func (s *Service) hostHealth(ctx context.Context, session, project, target string, now time.Time) (observability.Health, error) {
	if _, err := s.AuthenticateHuman(ctx, session); err != nil {
		return observability.Health{}, err
	}
	agent, generation, err := s.ReadHumanTargetAgent(ctx, session, project, target)
	if err != nil {
		return observability.Health{}, err
	}
	if s.health == nil {
		return observability.Health{}, errMetricsUnavailable
	}
	return s.health.Health(ctx, agent, generation, now)
}
