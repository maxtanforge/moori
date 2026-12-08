package storage

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

// Keep the original schema migration so older databases can pass through it.
const agentUpgradeSchema = `
CREATE TABLE agent_installations(agent TEXT NOT NULL,generation INTEGER NOT NULL,evidence TEXT NOT NULL,session TEXT NOT NULL,seen_ms INTEGER NOT NULL,PRIMARY KEY(agent,generation));
CREATE TABLE agent_upgrades(id TEXT PRIMARY KEY,agent TEXT NOT NULL,generation INTEGER NOT NULL,task TEXT NOT NULL,active INTEGER NOT NULL);
CREATE UNIQUE INDEX agent_upgrade_active ON agent_upgrades(agent,generation) WHERE active=1;
CREATE INDEX agent_upgrade_history ON agent_upgrades(agent,generation);`

var reportedAgentVersion = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$`)

// RecordAgentInstallation stores the authenticated container identity used to
// protect the running Agent from ordinary workload mutations.
func (s *Store) RecordAgentInstallation(ctx context.Context, agent string, generation int64, session string, p agentwire.Installation, now time.Time) error {
	if len(p.ContainerName) > 255 || len(p.ComposeProject) > 255 || session == "" ||
		!reportedAgentVersion.MatchString(p.Version) {
		return ErrInvalid
	}
	switch p.InstallMode {
	case agentwire.InstallOutsideDocker:
		if p.ContainerID != "" || p.ContainerName != "" || p.ComposeProject != "" {
			return ErrInvalid
		}
	case "docker", "compose", "external-compose":
		if (nodeops.Request{Action: nodeops.ContainerInspect, Target: p.ContainerID}).Validate() != nil {
			return ErrInvalid
		}
	default:
		return ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = validateAgentAt(ctx, tx, agent, generation, now); err != nil {
		return err
	}
	evidence, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO agent_installations VALUES(?,?,?,?,?)
  ON CONFLICT(agent,generation) DO UPDATE SET evidence=excluded.evidence,session=excluded.session,seen_ms=excluded.seen_ms
  WHERE evidence<>excluded.evidence OR session<>excluded.session OR seen_ms+15000<excluded.seen_ms`, agent, generation, string(evidence), session, now.UnixMilli()); err != nil {
		return err
	}
	return tx.Commit()
}
