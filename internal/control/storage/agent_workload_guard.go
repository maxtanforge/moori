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

const protectedAgentReason = "This container runs the node Agent. Use the Agent upgrade workflow."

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
	var p agentwire.UpgradePoll
	if err = json.Unmarshal(raw, &p); err != nil {
		return err
	}
	// The node resolves a release by Docker name after dispatch. Fence the verified ID
	// there too in case an external rename occurs after this check.
	if r.Action == nodeops.ContainerRelease {
		r.ProtectedAgentID = p.ContainerID
	}
	var matches bool
	switch {
	case isCompose:
		matches = p.ComposeProject != "" && p.ComposeProject == r.Target || p.ComposeProject == "" && (p.InstallMode == "compose" || p.InstallMode == "external-compose")
	case isNetwork:
		matches = r.Container == p.ContainerID
	default:
		matches = r.Target != "" && r.Target == p.ContainerID || r.Container != "" && r.Container == p.ContainerID || r.Name != "" && r.Name == p.ContainerName
		if r.Action == nodeops.ContainerRelease && r.Container == "" && p.ContainerName == "" {
			matches = true
		}
	}
	if matches {
		return errors.Join(ErrAccessDenied, errors.New(protectedAgentReason))
	}
	return nil
}
