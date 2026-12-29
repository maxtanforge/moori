package node

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/maxtanforge/moori/internal/control/human/node/model"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/node/localinv"
)

// resources returns the original inventory bytes alongside the visible state
// so the HTTP layer can revalidate the snapshot without serializing it twice.
func (s *Service) resources(ctx context.Context, id string, now time.Time) (model.ResourcesVO, json.RawMessage, error) {
	name, version, err := s.NodePresentation(ctx, id)
	if err != nil {
		return model.ResourcesVO{}, nil, err
	}
	view := model.ResourcesVO{Agent: id, DisplayName: name, Version: version}
	var inventory json.RawMessage
	state := s.nodeState
	if state == nil {
		state = s.health
	}
	switch {
	case id == storage.LocalExecutorID && !s.localExecution:
		view.Message = s.localMessage
		view.Contact = "disabled"
	case state == nil:
		view.Message = "节点资源存储不可用。"
	default:
		view.Message = "等待节点首次上报资源。"
		generation, err := s.AgentGeneration(ctx, id)
		if err == nil {
			err = s.ValidateAgent(ctx, id, generation)
		}
		if errors.Is(err, sql.ErrNoRows) || errors.Is(err, storage.ErrConflict) {
			view.Contact = "disabled"
			view.Message = "节点未登记或凭证已失效。"
			break
		}
		if err != nil {
			return model.ResourcesVO{}, nil, err
		}
		view.Capabilities, err = s.AgentCapabilities(ctx, id, generation)
		if err != nil {
			return model.ResourcesVO{}, nil, err
		}
		health, err := state.Health(ctx, id, generation, now)
		if err != nil {
			return model.ResourcesVO{}, nil, err
		}
		view.Contact = health.Contact
		view.LastContact = health.LastContact
		if health.Contact == "online" {
			view.Management, err = s.NodeOperationAvailable(ctx, id, generation, now)
			if err != nil {
				return model.ResourcesVO{}, nil, err
			}
		}
		record, err := state.AgentInventory(ctx, id)
		if err != nil {
			return model.ResourcesVO{}, nil, err
		}
		var overview localinv.Overview
		if record.Generation == generation && len(record.Overview) > 0 && json.Unmarshal(record.Overview, &overview) == nil {
			inventory = record.Overview
			view.Available = true
			view.Overview = &overview
			view.Generation = generation
			view.UpdatedAt = record.UpdatedAt
			const maxAge = 2 * time.Minute
			view.Stale = record.UpdatedAt == nil || now.Sub(*record.UpdatedAt) > maxAge ||
				now.Sub(overview.DockerSampledAt()) > maxAge
			view.Message = ""
		}
	}
	return view, inventory, nil
}
