package pipeline

import (
	"context"

	"github.com/maxtanforge/moori/internal/control/human/pipeline/model"
	"github.com/maxtanforge/moori/internal/control/storage"
	domain "github.com/maxtanforge/moori/internal/core/pipeline"
)

// Repository is the pipeline persistence boundary.
type Repository interface {
	ConfirmCIBindingRuntime(ctx context.Context, session string, before, next storage.CIPipelineTarget, decision storage.BindingDecision) (storage.CIPipelineTarget, error)
	CreateCIPipelineTarget(ctx context.Context, session string, b storage.CIPipelineTarget) (storage.CIPipelineTarget, error)
	DeleteCIPipelineToken(ctx context.Context, session, id string) error
	DeleteCITarget(ctx context.Context, session string, before storage.CIPipelineTarget, decision storage.BindingDecision) error
	FindCIContainerTarget(ctx context.Context, session, node, name string, generation int64) (storage.CIPipelineTarget, error)
	IssuePipelineToken(ctx context.Context, session string, cmd domain.IssueCommand) (string, error)
	ListCIPipelineTargets(ctx context.Context, session, after string) (storage.CatalogPage[storage.CIPipelineTarget], error)
	PageCIPipelineRuns(ctx context.Context, session, target, after string, limit int) (storage.DeploymentRunPage, error)
	PageCIPipelineTokens(ctx context.Context, session, target, after string) (storage.CatalogPage[storage.CIPipelineToken], error)
	PageContainerDeploymentRuns(ctx context.Context, session, agent string, generation int64, name, containerID, after string, limit int) (storage.DeploymentRunPage, error)
	RevokeCIPipelineToken(ctx context.Context, session, id string) error
	SetCIGrant(ctx context.Context, session, id string, g domain.TargetGrant, remove bool) error
	SetCINodeGrant(ctx context.Context, session, id string, g domain.NodeGrant, remove bool) error
	UpdateCIBinding(ctx context.Context, session string, before, next storage.CIPipelineTarget, decision storage.BindingDecision) (storage.CIPipelineTarget, error)
}

type Service struct {
	Repository
}

func (s *Service) updateBinding(ctx context.Context, session string, input model.UpdateBindingReq) (storage.CIPipelineTarget, error) {
	update := s.UpdateCIBinding
	if input.ConfirmRuntime {
		update = s.ConfirmCIBindingRuntime
	}
	return update(ctx, session, input.Before, input.Next, input.Decision)
}
