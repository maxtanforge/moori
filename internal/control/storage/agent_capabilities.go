package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
)

func (s *Store) RecordAgentCapabilities(ctx context.Context, agent string, generation int64, selected []string) error {
	data, err := json.Marshal(selected)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE agent_credentials SET reported_capabilities=? WHERE agent=? AND generation=? AND revoked=0 AND reported_capabilities<>?`, string(data), agent, generation, string(data))
	return err
}

func agentCapabilities(ctx context.Context, q queryRower, agent string, generation int64) ([]string, error) {
	var data string
	err := q.QueryRowContext(ctx, `SELECT reported_capabilities FROM agent_credentials WHERE agent=? AND generation=?`, agent, generation).Scan(&data)
	if err != nil {
		return nil, err
	}
	var caps []string
	err = json.Unmarshal([]byte(data), &caps)
	return caps, err
}

func (s *Store) AgentCapabilities(ctx context.Context, agent string, generation int64) ([]string, error) {
	caps, err := agentCapabilities(ctx, s.db, agent, generation)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return caps, err
}

func requireNodeCapability(ctx context.Context, q queryRower, agent string, generation int64, required string) error {
	if agent == LocalExecutorID {
		return nil
	}
	caps, err := agentCapabilities(ctx, q, agent, generation)
	// Trusted in-process executors have no remote enrollment credential.
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !slices.Contains(caps, required) {
		return fmt.Errorf("%w: %s", nodecaps.ErrIncompatible, required)
	}
	return nil
}

func (s *Store) RequireNodeCapability(ctx context.Context, agent string, generation int64, required string) error {
	return requireNodeCapability(ctx, s.db, agent, generation, required)
}
