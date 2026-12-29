package node

import (
	"context"
	"encoding/json"
	"errors"
	"time"
	"unicode/utf8"

	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

// Repository is the node persistence boundary.
type Repository interface {
	AgentCapabilities(ctx context.Context, agent string, generation int64) ([]string, error)
	AgentGeneration(ctx context.Context, agent string) (int64, error)
	AuthorizeRegistryOperation(ctx context.Context, session, agent, project, target, registryID, value string) error
	CompleteNodeOperation(ctx context.Context, agent string, generation int64, id string, state nodeops.State, failure string, result *nodeops.Result, now time.Time) error
	CreateHumanAgentToken(ctx context.Context, session, id, requestKey string) (storage.IssuedAgentToken, error)
	DeleteHumanAgent(ctx context.Context, session, agent string, generation int64) error
	GetNodeOperation(ctx context.Context, token, agent, id string, now time.Time) (nodeops.Operation, error)
	HumanPlatformAdmin(ctx context.Context, token string) (bool, error)
	ListHumanAgents(ctx context.Context, token, after string) (storage.AgentChoicePage, error)
	ListNodeOperationHistory(ctx context.Context, token, agent, id string, now time.Time) ([]storage.NodeOperationHistoryEntry, error)
	ListVolumeGrants(ctx context.Context, session, node string, generation int64, volume string) ([]storage.VolumeGrant, error)
	NodeOperationAvailable(ctx context.Context, agent string, generation int64, now time.Time) (bool, error)
	NodePresentation(ctx context.Context, id string) (name, version string, err error)
	PageNodeOperationHistory(ctx context.Context, token, agent, after string, limit int, now time.Time) (storage.NodeOperationHistoryPage, error)
	QueueNodeOperation(ctx context.Context, token, agent string, generation int64, req nodeops.Request, now time.Time) (nodeops.Operation, error)
	SetHumanNodeDisplayName(ctx context.Context, token, id, name string) error
	SetVolumeGrant(ctx context.Context, session, node string, generation int64, volume string, g storage.VolumeGrant, remove bool) error
	StartLocalNodeOperation(ctx context.Context, token string, generation int64, req nodeops.Request, now time.Time) (nodeops.Operation, error)
	ValidateAgent(ctx context.Context, id string, generation int64) error
}

type Service struct {
	Repository
	agentInvitation   func(string) string
	health            *observability.Store
	nodeState         *observability.Store
	localExecution    bool
	localMessage      string
	runLocalOperation RunLocalNodeOperation
}

var errLocalUnavailable = errors.New("local Docker execution is unavailable")

func (s *Service) submit(ctx context.Context, token, agent string, req nodeops.Request) (nodeops.Operation, bool, error) {
	if req.Generation <= 0 || req.Validate() != nil {
		return nodeops.Operation{}, false, storage.ErrInvalid
	}

	admin, err := s.HumanPlatformAdmin(ctx, token)
	if err != nil {
		return nodeops.Operation{}, false, err
	}
	if !admin {
		return nodeops.Operation{}, false, storage.ErrAccessDenied
	}
	if agent == storage.LocalExecutorID && !s.localExecution {
		return nodeops.Operation{}, false, errLocalUnavailable
	}
	if scope, image, ok := req.RegistryAccess(); ok && (req.Action.Registry() || req.Edit != nil && req.Edit.PullScope != nil) {
		if err := s.AuthorizeRegistryOperation(ctx, token, agent, scope.Project, scope.Target, scope.RegistryID, image); err != nil {
			return nodeops.Operation{}, false, err
		}
	}
	var op nodeops.Operation
	direct := agent == storage.LocalExecutorID && s.runLocalOperation != nil && req.LocalDirect()
	if direct {
		op, err = s.StartLocalNodeOperation(ctx, token, req.Generation, req, time.Now())
	} else {
		op, err = s.QueueNodeOperation(ctx, token, agent, req.Generation, req, time.Now())
	}
	if err != nil {
		return nodeops.Operation{}, false, err
	}

	if direct && op.State == nodeops.Running {
		op = s.finishLocalNodeOperation(ctx, token, op, req)
		if op.State != nodeops.Running {
			return op, true, nil
		}
	}
	return op, false, nil
}

func (s *Service) finishLocalNodeOperation(ctx context.Context, token string, op nodeops.Operation, req nodeops.Request) nodeops.Operation {
	req.Operation = op.ID
	runCtx, cancel := context.WithTimeout(ctx, req.Action.Timeout())
	defer cancel()
	result, err := s.runLocalOperation(runCtx, req)
	state, failure, output := localNodeOperationOutcome(runCtx, req.Action, result, err)

	// Record the outcome even if the browser disconnects during Docker execution.
	saveCtx, done := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer done()
	if s.CompleteNodeOperation(saveCtx, op.Agent, op.Generation, op.ID, state, failure, output, time.Now()) != nil {
		return op
	}
	finished, err := s.GetNodeOperation(saveCtx, token, op.Agent, op.ID, time.Now())
	if err != nil {
		return op
	}
	return finished
}

func localNodeOperationOutcome(ctx context.Context, action nodeops.Action, result nodeops.Result, err error) (nodeops.State, string, *nodeops.Result) {
	if err != nil {
		if action.Mutates() && (ctx.Err() != nil || errors.Is(err, nodeops.ErrOutcomeUnknown) ||
			errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)) {
			return nodeops.Uncertain, "Docker did not confirm the result. Refresh resources before retrying.", nil
		}
		message := err.Error()
		message = message[:min(len(message), 500)]
		for !utf8.ValidString(message) && message != "" {
			message = message[:len(message)-1]
		}
		if message == "" {
			message = "the Docker operation failed"
		}
		return nodeops.Failed, message, nil
	}
	encoded, marshalErr := json.Marshal(result)
	if marshalErr != nil || len(encoded) > nodeops.MaxResultBytes || len(result.Log) > 3*nodeops.MaxLogBytes {
		return nodeops.Failed, "the Docker response exceeded the operation output limit", nil
	}
	return nodeops.Succeeded, "", &result
}
