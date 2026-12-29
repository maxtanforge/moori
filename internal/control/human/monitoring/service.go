package monitoring

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/monitoring/model"
	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
)

// Repository is the monitoring persistence boundary.
type Repository interface {
	AgentGeneration(ctx context.Context, agent string) (int64, error)
	AlertNotificationTargets(ctx context.Context) ([]string, error)
	AlertSettings(ctx context.Context) (storage.AlertSettings, bool, error)
	AlertTargets(ctx context.Context, session string) ([]storage.AlertTarget, error)
	ClearAlertSettings(ctx context.Context, session string) error
	CreateAlertTarget(ctx context.Context, session, rawURL string) (storage.AlertTarget, error)
	DeleteAlertTarget(ctx context.Context, session, id string) error
	HumanPlatformAdmin(ctx context.Context, token string) (bool, error)
	ListHumanAgents(ctx context.Context, token, after string) (storage.AgentChoicePage, error)
	MonitoringEvents(ctx context.Context, agent string, generation int64, from, until time.Time) ([]storage.MonitoringEvent, error)
	PlatformDeploymentSummary(ctx context.Context, token string, windowStart time.Time) (storage.DeploymentSummary, error)
	SetAlertSettings(ctx context.Context, session string, settings storage.AlertSettings) error
	ValidateAgent(ctx context.Context, id string, generation int64) error
}

type Service struct {
	Repository
	health         *observability.Store
	nodeState      *observability.Store
	localExecution bool
}

const overviewWindow = 24 * time.Hour

func (s *Service) overview(ctx context.Context, token string, now time.Time) (model.OverviewVO, error) {
	response := model.OverviewVO{Enabled: s.health != nil}
	summary, err := s.PlatformDeploymentSummary(ctx, token, now.Add(-overviewWindow))
	if err != nil {
		return model.OverviewVO{}, err
	}
	response.Deployments = summary
	state := s.nodeState
	if state == nil {
		state = s.health
	}
	response.NodeStateAvailable = state != nil
	for after := ""; ; {
		page, err := s.ListHumanAgents(ctx, token, after)
		if err != nil {
			return model.OverviewVO{}, err
		}
		nodes := page.Items
		if after == "" && s.localExecution {
			nodes = append([]storage.AgentChoice{{ID: storage.LocalExecutorID, Generation: 1}}, nodes...)
		}
		response.Nodes.Total += len(nodes)
		for _, node := range nodes {
			if !response.NodeStateAvailable {
				break
			}
			generation, err := s.AgentGeneration(ctx, node.ID)
			if errors.Is(err, sql.ErrNoRows) || errors.Is(err, storage.ErrConflict) {
				response.Nodes.Disabled++
				continue
			}
			if err != nil {
				return model.OverviewVO{}, err
			}
			health, err := state.Health(ctx, node.ID, generation, now)
			if err != nil {
				response.NodeStateAvailable = false
				break
			}
			switch health.Contact {
			case "online":
				response.Nodes.Online++
			case "offline":
				response.Nodes.Offline++
			default:
				response.Nodes.NeverSeen++
			}
		}
		if page.Next == "" {
			break
		}
		after = page.Next
	}
	if !response.NodeStateAvailable {
		response.Nodes = model.NodeCounts{Total: response.Nodes.Total}
	}
	if s.health != nil {
		alerts, err := s.health.AlertSummary(ctx, now, overviewWindow)
		if err != nil {
			response.Enabled = false
		} else {
			response.Alerts = alerts
		}
	}
	return response, nil
}

func (s *Service) nodes(ctx context.Context, session, after string, now time.Time) (model.NodesVO, error) {
	result := model.NodesVO{Enabled: s.health != nil, Items: make([]model.NodeHealthVO, 0)}
	if s.health == nil && s.nodeState == nil {
		return result, nil
	}

	page, err := s.ListHumanAgents(ctx, session, after)
	if err != nil {
		return model.NodesVO{}, err
	}
	nodes := page.Items
	if s.localExecution && after == "" {
		nodes = append([]storage.AgentChoice{{ID: storage.LocalExecutorID, Generation: 1}}, nodes...)
	}

	for _, node := range nodes {
		var item observability.Health
		var err error
		if s.health != nil {
			item, err = s.health.Health(ctx, node.ID, node.Generation, now)
		}
		if s.nodeState != nil && (s.health == nil || err != nil) {
			item, err = s.nodeState.Health(ctx, node.ID, node.Generation, now)
		}
		if err != nil {
			return model.NodesVO{}, err
		}
		result.Items = append(result.Items, model.NodeHealthVO{Health: item, Version: node.Version})
	}
	result.Next = page.Next
	return result, nil
}

var errMonitoringDisabled = errors.New("node monitoring is disabled or unavailable")

func (s *Service) monitorGeneration(ctx context.Context, agent string) (int64, error) {
	if s.health == nil {
		return 0, errMonitoringDisabled
	}
	if agent == "" || len(agent) > 128 {
		return 0, storage.ErrInvalid
	}
	if agent == storage.LocalExecutorID && !s.localExecution {
		return 0, sql.ErrNoRows
	}
	generation, err := s.AgentGeneration(ctx, agent)
	if err != nil {
		return 0, err
	}
	if err = s.ValidateAgent(ctx, agent, generation); errors.Is(err, storage.ErrConflict) {
		return 0, sql.ErrNoRows
	}
	return generation, err
}

func (s *Service) history(ctx context.Context, agent string, generation int64, container string, window time.Duration, now time.Time) (model.HistoryVO, error) {
	from := now.Add(-window)
	history, err := s.health.MetricHistory(ctx, agent, generation, container, window, now)
	if err != nil {
		return model.HistoryVO{}, err
	}
	events, err := s.MonitoringEvents(ctx, agent, generation, from, now)
	if err != nil {
		return model.HistoryVO{}, err
	}
	return model.HistoryVO{History: history, Generation: generation, From: from, Until: now, Events: events}, nil
}

func (s *Service) alerts(ctx context.Context, agent string, generation int64) (model.AlertsVO, error) {
	items, err := s.health.AlertHistory(ctx, agent, generation, 100)
	return model.AlertsVO{Generation: generation, Items: items}, err
}

func (s *Service) settings(ctx context.Context) (model.SettingsVO, error) {
	settings, custom, err := s.AlertSettings(ctx)
	if err != nil {
		return model.SettingsVO{}, err
	}
	if !custom {
		def := observability.DefaultPolicy()
		settings = storage.AlertSettings{CPUPercent: def.CPUPercent, MemoryPercent: def.MemoryPercent,
			SustainedSeconds: int(def.SustainedFor / time.Second)}
	}
	targets, err := s.AlertNotificationTargets(ctx)
	if err != nil {
		return model.SettingsVO{}, err
	}
	return model.SettingsVO{
		Enabled: s.health != nil, Custom: custom,
		CPUPercent: settings.CPUPercent, MemoryPercent: settings.MemoryPercent,
		SustainedSeconds: settings.SustainedSeconds, UpdatedBy: settings.UpdatedBy,
		UpdatedAt: settings.UpdatedAt, Targets: len(targets),
	}, nil
}
