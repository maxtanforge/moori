package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

const protectedAgentReason = "This container runs the node Agent. Use the original deployment on its host to update it."

func guardAgentWorkload(ctx context.Context, q queryRower, agent string, generation int64, r *nodeops.Request) error {
	if !r.Action.Mutates() {
		return nil
	}
	isContainer := strings.HasPrefix(string(r.Action), "container.")
	isNetwork := r.Action == nodeops.NetworkConnect || r.Action == nodeops.NetworkDisconnect
	isCompose := r.Action.ComposeFileOperation() || r.Action == nodeops.ComposeRemove
	if !isContainer && !isNetwork && !isCompose {
		return nil
	}
	var raw []byte
	err := q.QueryRowContext(ctx, "SELECT evidence FROM agent_installations WHERE agent=? AND generation=?", agent, generation).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var p agentwire.Installation
	if err = json.Unmarshal(raw, &p); err != nil {
		return err
	}
	if p.Protects(r) {
		return errors.Join(ErrAccessDenied, errors.New(protectedAgentReason))
	}
	return nil
}
