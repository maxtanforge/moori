package storage

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

const agentUpgradeSchema = `
CREATE TABLE agent_installations(agent TEXT NOT NULL,generation INTEGER NOT NULL,evidence TEXT NOT NULL,session TEXT NOT NULL,seen_ms INTEGER NOT NULL,PRIMARY KEY(agent,generation));
CREATE TABLE agent_upgrades(id TEXT PRIMARY KEY,agent TEXT NOT NULL,generation INTEGER NOT NULL,task TEXT NOT NULL,active INTEGER NOT NULL);
CREATE UNIQUE INDEX agent_upgrade_active ON agent_upgrades(agent,generation) WHERE active=1;
CREATE INDEX agent_upgrade_history ON agent_upgrades(agent,generation);`

type AgentUpgradeStage struct {
	State string `json:"state"`
	AtMS  int64  `json:"at_ms"`
}

type AgentUpgrade struct {
	History       []AgentUpgradeStage `json:"history,omitempty"`
	ID            string              `json:"id"`
	Agent         string              `json:"agent"`
	Generation    int64               `json:"generation"`
	State         string              `json:"state"`
	SourceID      string              `json:"source_id"`
	SourceVersion string              `json:"source_version"`
	SourceImage   string              `json:"source_image"`
	InstallMode   string              `json:"install_mode"`
	TargetVersion string              `json:"target_version"`
	TargetImage   string              `json:"target_image"`
	Candidate     string              `json:"candidate,omitempty"`
	Reason        string              `json:"reason,omitempty"`
	SourceSession string              `json:"source_session,omitempty"`
	DeadlineMS    int64               `json:"deadline_ms"`
	UpdatedMS     int64               `json:"updated_ms"`
}

var upgradeFullID = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Identity is also available for locally built Agents reporting "dev".
var reportedAgentVersion = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$`)
var agentVersion = regexp.MustCompile(`^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$`)

func readAgentUpgrade(ctx context.Context, q queryRower, agent string, generation int64, id string) (t AgentUpgrade, err error) {
	var data string
	err = q.QueryRowContext(ctx, "SELECT task FROM agent_upgrades WHERE agent=? AND generation=? AND ((?='' AND active=1) OR id=?)", agent, generation, id, id).Scan(&data)
	if err == nil {
		err = json.Unmarshal([]byte(data), &t)
	}
	return
}

func (t *AgentUpgrade) save(ctx context.Context, tx *sql.Tx, now time.Time) error {
	t.UpdatedMS = now.UnixMilli()
	if len(t.History) == 0 || t.History[len(t.History)-1].State != t.State {
		t.History = append(t.History, AgentUpgradeStage{State: t.State, AtMS: t.UpdatedMS})
	}
	active := t.State != "committed" && t.State != "rolled_back" && t.State != "failed" && t.State != "canceled" && t.State != "resolved"
	data, err := json.Marshal(t)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO agent_upgrades(id,agent,generation,task,active) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET task=excluded.task,active=excluded.active", t.ID, t.Agent, t.Generation, string(data), active)
	return err
}

func (s *Store) StartAgentUpgrade(ctx context.Context, token, agent string, generation int64, sourceID, image, version string, now time.Time) (t AgentUpgrade, err error) {
	if agent == LocalExecutorID || !agentVersion.MatchString(version) || len(version) > 100 {
		return t, ErrInvalid
	}
	desired, err := nodeops.ContainerReleaseImage(image)
	if err != nil {
		return t, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return t, err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, token)
	if err != nil {
		return t, err
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return t, err
	}
	if err = validateAgentAt(ctx, tx, agent, generation, now); err != nil {
		return t, err
	}
	current, e := readAgentUpgrade(ctx, tx, agent, generation, "")
	if e == nil {
		if current.SourceID == sourceID && current.TargetImage == image && current.TargetVersion == version {
			return current, nil
		}
		return t, ErrTargetBusy
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return t, e
	}
	var raw, session string
	var seen int64
	err = tx.QueryRowContext(ctx, "SELECT evidence,session,seen_ms FROM agent_installations WHERE agent=? AND generation=?", agent, generation).Scan(&raw, &session, &seen)
	if err != nil {
		return t, err
	}
	var src agentwire.UpgradePoll
	if err = json.Unmarshal([]byte(raw), &src); err != nil {
		return t, err
	}
	old, err := nodeops.ContainerReleaseImage(src.ImageDigest)
	if err != nil || old.Host != desired.Host || old.Repository != desired.Repository || src.ContainerID != sourceID || src.ImageDigest == image || src.Version == version {
		return t, ErrInvalid
	}
	if now.Sub(time.UnixMilli(seen)) > time.Minute {
		return t, ErrConflict
	}
	capability := nodecaps.AgentUpgradeDocker
	switch src.InstallMode {
	case "compose":
		capability = nodecaps.AgentUpgradeCompose
	case "docker":
	default:
		return t, ErrInvalid
	}
	if err = requireNodeCapability(ctx, tx, agent, generation, capability); err != nil {
		return t, err
	}
	t = AgentUpgrade{ID: strings.ToLower(rand.Text()), Agent: agent, Generation: generation, State: "waiting", SourceID: sourceID, SourceImage: src.ImageDigest, SourceVersion: src.Version, SourceSession: session, InstallMode: src.InstallMode, TargetImage: image, TargetVersion: version, UpdatedMS: now.UnixMilli()}
	if err = t.save(ctx, tx, now); err != nil {
		return t, err
	}
	if err = addProjectAudit(ctx, tx, "", "agent.upgrade.requested", actor, t.ID, agent+" / "+version); err != nil {
		return t, err
	}
	return t, tx.Commit()
}

func (s *Store) CancelAgentUpgrade(ctx context.Context, token, agent string, generation int64, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, token)
	if err != nil {
		return err
	}
	t, err := readAgentUpgrade(ctx, tx, agent, generation, id)
	if err != nil {
		return err
	}
	if t.State != "waiting" {
		return ErrState
	}
	t.State = "canceled"
	if err = t.save(ctx, tx, time.Now()); err != nil {
		return err
	}
	if err = addProjectAudit(ctx, tx, "", "agent.upgrade.canceled", actor, t.ID, agent); err != nil {
		return err
	}
	return tx.Commit()
}

type AgentInstallation struct {
	agentwire.UpgradePoll
	SeenMS int64 `json:"seen_ms"`
}

func (s *Store) AgentUpgradeStatus(ctx context.Context, token, agent string, generation int64, id string) (*AgentInstallation, *AgentUpgrade, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	if _, err = platformActor(ctx, tx, token); err != nil {
		return nil, nil, err
	}
	var p *AgentInstallation
	var seen int64
	var raw string
	err = tx.QueryRowContext(ctx, "SELECT evidence,seen_ms FROM agent_installations WHERE agent=? AND generation=?", agent, generation).Scan(&raw, &seen)
	if err == nil {
		if err = json.Unmarshal([]byte(raw), &p); err != nil {
			return nil, nil, err
		}
		p.SeenMS = seen
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, err
	}
	t, err := readAgentUpgrade(ctx, tx, agent, generation, id)
	if id == "" && errors.Is(err, sql.ErrNoRows) {
		var recent string
		err = tx.QueryRowContext(ctx, "SELECT id FROM agent_upgrades WHERE agent=? AND generation=? ORDER BY rowid DESC LIMIT 1", agent, generation).Scan(&recent)
		if errors.Is(err, sql.ErrNoRows) {
			return p, nil, nil
		}
		if err == nil {
			t, err = readAgentUpgrade(ctx, tx, agent, generation, recent)
		}
	}
	if err != nil {
		return nil, nil, err
	}
	return p, &t, nil
}

func (s *Store) PollAgentUpgrade(ctx context.Context, agent string, generation int64, session string, p agentwire.UpgradePoll, now time.Time) (cmd agentwire.UpgradeCommand, err error) {
	if p.WorkflowURL != agentwire.UpgradeWorkflowURL(p.InstallMode, p.WorkflowURL) {
		return cmd, ErrInvalid
	}
	if len(p.ContainerName) > 255 || len(p.ComposeProject) > 255 || session == "" || len(p.Reason) > 512 || !reportedAgentVersion.MatchString(p.Version) || len(p.UpgradeID) > 128 || !upgradeFullID.MatchString(p.ContainerID) {
		return cmd, ErrInvalid
	}
	if _, err = nodeops.ContainerReleaseImage(p.ImageDigest); p.ImageDigest != "" && err != nil {
		return cmd, ErrInvalid
	}
	if p.InstallMode != "docker" && p.InstallMode != "compose" && p.InstallMode != "external-compose" {
		return cmd, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return cmd, err
	}
	defer tx.Rollback()
	if err = validateAgentAt(ctx, tx, agent, generation, now); err != nil {
		return cmd, err
	}
	evidence, _ := json.Marshal(p)
	_, err = tx.ExecContext(ctx, "INSERT INTO agent_installations VALUES(?,?,?,?,?) ON CONFLICT(agent,generation) DO UPDATE SET evidence=excluded.evidence,session=excluded.session,seen_ms=excluded.seen_ms WHERE evidence<>excluded.evidence OR session<>excluded.session OR seen_ms+15000<excluded.seen_ms", agent, generation, string(evidence), session, now.UnixMilli())
	if err != nil {
		return cmd, err
	}
	t, err := readAgentUpgrade(ctx, tx, agent, generation, p.UpgradeID)
	if errors.Is(err, sql.ErrNoRows) {
		return cmd, tx.Commit()
	}
	if err != nil {
		return cmd, err
	}
	previousState, previousReason := t.State, t.Reason
	cmd = agentwire.UpgradeCommand{UpgradeID: t.ID, SourceContainerID: t.SourceID, SourceImage: t.SourceImage, TargetImage: t.TargetImage, TargetVersion: t.TargetVersion, DeadlineMS: t.DeadlineMS}
	source := p.ContainerID == t.SourceID && p.ImageDigest == t.SourceImage && p.Version == t.SourceVersion
	candidate := p.ContainerID != t.SourceID && p.ContainerID == p.CandidateID && session != t.SourceSession && p.Version == t.TargetVersion && p.ImageDigest == t.TargetImage
	switch {
	case t.State == "waiting" && p.UpgradeID == "":
		var busy bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM node_operations WHERE agent=? AND generation=? AND (state IN ('running','uncertain') OR restore_fenced=1)) OR EXISTS(SELECT 1 FROM target_slots x JOIN deployments d ON d.id=x.deployment_id WHERE d.agent=?)`, agent, generation, agent).Scan(&busy)
		if err != nil {
			return cmd, err
		}
		if !source {
			t.State = "failed"
			t.Reason = "原容器已变更"
		} else if !busy {
			if err = requireRecoveryComplete(ctx, tx); err != nil {
				return cmd, err
			}
			t.State = "preparing"
			t.SourceSession = session
			t.DeadlineMS = now.Add(10 * time.Minute).UnixMilli()
			cmd.DeadlineMS = t.DeadlineMS
			cmd.Action = "start"
		}
	case t.State == "preparing" && source && p.UpgradeID == "" && now.UnixMilli() < t.DeadlineMS:
		cmd.Action = "start"
	case t.State == "preparing" && p.UpgradeID == "" && now.UnixMilli() >= t.DeadlineMS:
		t.State = "manual"
		t.Reason = "执行窗口已过，节点没有对应的升级记录"
	case t.State == "resolved" && p.UpgradeID == t.ID && t.Candidate == p.ContainerID:
		cmd.Action = "resolved"
		cmd.CandidateID = p.ContainerID
	case p.UpgradeID != t.ID:
	case t.State == "committed":
		if p.Phase == t.State && p.Decision == "commit" && candidate && t.Candidate == p.ContainerID {
			cmd.Action = "ack"
		}
	case t.State == "rolled_back":
		if p.Phase == t.State && p.Decision == "rollback" && p.ContainerID == t.Candidate && p.ImageDigest == t.SourceImage && p.Version == t.SourceVersion {
			cmd.Action = "ack"
		}
	case t.State == "failed":
		if p.Phase == t.State && source {
			cmd.Action = "ack"
		}
	case t.State == "manual":
	case t.State == "canceled":
	case t.State == "resolved":
	case t.State == "verifying" && p.Phase == "committed" && p.Decision == "commit" && candidate && t.Candidate == p.ContainerID:
		t.State = "committed"
		cmd.Action = "ack"
	case p.Phase == "rolled_back" && p.Decision == "rollback" && p.ImageDigest == t.SourceImage && p.Version == t.SourceVersion && (source || t.InstallMode == "compose"):
		t.State = "rolled_back"
		t.Candidate = p.ContainerID
		cmd.Action = "ack"
	case p.Phase == "failed" && source:
		t.State = "failed"
		t.Reason = p.Reason
		cmd.Action = "ack"
	case p.Phase == "manual":
		t.State = "manual"
		t.Reason = p.Reason
	case p.Phase == "rolling_back":
		t.State = "rolling_back"
	case p.Phase == "switching" && t.State == "preparing":
		t.State = "switching"
	case p.Phase == "verifying" && candidate && (t.Candidate == "" || t.Candidate == p.ContainerID) && (t.State == "preparing" || t.State == "switching" || t.State == "verifying") && p.Decision == "" && now.UnixMilli() < t.DeadlineMS:
		t.Candidate = p.ContainerID
		t.State = "verifying"
		cmd.CandidateID = t.Candidate
		cmd.Action = "ready"
	}
	if t.State != previousState || t.Reason != previousReason {
		if err = addProjectAudit(ctx, tx, "", "agent.upgrade."+t.State, "agent:"+agent, t.ID, t.TargetVersion); err != nil {
			return cmd, err
		}
		if err = t.save(ctx, tx, now); err != nil {
			return cmd, err
		}
	}
	return cmd, tx.Commit()
}

// ResolveAgentUpgrade releases a manual fence only after the administrator and
// the authenticated node independently identify the same restored installation.
func (s *Store) ResolveAgentUpgrade(ctx context.Context, token, agent string, generation int64, id, containerID, version, image string, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, token)
	if err != nil {
		return err
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return err
	}
	t, err := readAgentUpgrade(ctx, tx, agent, generation, id)
	if err != nil {
		return err
	}
	if err = validateAgentAt(ctx, tx, agent, generation, now); err != nil {
		return err
	}
	if t.State != "manual" {
		return ErrState
	}
	var raw string
	var seen int64
	if err = tx.QueryRowContext(ctx, "SELECT evidence,seen_ms FROM agent_installations WHERE agent=? AND generation=?", agent, generation).Scan(&raw, &seen); err != nil {
		return err
	}
	var p agentwire.UpgradePoll
	if err = json.Unmarshal([]byte(raw), &p); err != nil {
		return err
	}
	stable := p.Phase == "" || p.Phase == "manual" || p.Phase == "failed" || p.Phase == "rolled_back" || p.Phase == "committed"
	recognized := image == t.SourceImage && version == t.SourceVersion || image == t.TargetImage && version == t.TargetVersion
	if !stable || !recognized || now.Sub(time.UnixMilli(seen)) > time.Minute || p.ContainerID != containerID || p.Version != version || p.ImageDigest != image || image == "" || (p.UpgradeID != "" && p.UpgradeID != id) {
		return ErrConflict
	}
	t.State = "resolved"
	t.Candidate = containerID
	t.Reason = "管理员已核对运行实例"
	if err = t.save(ctx, tx, now); err != nil {
		return err
	}
	if err = addProjectAudit(ctx, tx, "", "agent.upgrade.resolved", actor, id, containerID+" / "+version); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) PlannedAgentRestart(ctx context.Context, agent string, gen int64, now time.Time) (bool, error) {
	var planned bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM agent_upgrades WHERE agent=? AND generation=? AND active=1 AND json_extract(task,'$.state') IN ('preparing','switching','verifying','rolling_back') AND json_extract(task,'$.deadline_ms')>?)`, agent, gen, now.UnixMilli()).Scan(&planned)
	return planned, err
}
