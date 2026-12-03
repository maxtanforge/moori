package storage

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

//go:embed volume_grants.sql
var volumeGrantSchema string

type VolumeGrant struct {
	Project    string `json:"project"`
	Target     string `json:"target"`
	InstanceID string `json:"instance_id"`
	Mode       string `json:"mode"`
}

const effectiveVolumeGrantFrom = ` FROM volume_grants g JOIN volume_grant_placements p
  ON p.target=g.target AND p.agent=g.agent AND p.generation=g.generation `

func effectiveVolumeGrants(ctx context.Context, tx *sql.Tx, project, target, node string, generation int64) (map[string]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT g.volume,g.mode"+effectiveVolumeGrantFrom+
		"WHERE p.project=? AND p.target=? AND p.agent=? AND p.generation=?", project, target, node, generation)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grants := make(map[string]string)
	for rows.Next() {
		var name, mode string
		if err := rows.Scan(&name, &mode); err != nil {
			return nil, err
		}
		grants[name] = mode
	}
	return grants, rows.Err()
}

func checkVolumeGrantNode(ctx context.Context, tx *sql.Tx, node string, generation int64, volume string) error {
	if node == "" || generation <= 0 || (nodeops.Request{Action: nodeops.VolumeInspect, Target: volume}).Validate() != nil {
		return ErrInvalid
	}
	var current bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM agent_certificates WHERE agent=? AND generation=?)", node, generation).Scan(&current); err != nil {
		return err
	}
	if !current {
		return ErrConflict
	}
	return nil
}

func (s *Store) ListVolumeGrants(ctx context.Context, session, node string, generation int64, volume string) ([]VolumeGrant, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = platformActor(ctx, tx, session); err != nil {
		return nil, err
	}
	if err = checkVolumeGrantNode(ctx, tx, node, generation, volume); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT p.project,p.target,p.instance_id,g.mode"+effectiveVolumeGrantFrom+
		"WHERE g.agent=? AND g.generation=? AND g.volume=? ORDER BY p.project,p.target", node, generation, volume)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grants := []VolumeGrant{}
	for rows.Next() {
		var g VolumeGrant
		if err = rows.Scan(&g.Project, &g.Target, &g.InstanceID, &g.Mode); err != nil {
			return nil, err
		}
		grants = append(grants, g)
	}
	return grants, rows.Err()
}

func (s *Store) SetVolumeGrant(ctx context.Context, session, node string, generation int64, volume string, g VolumeGrant, remove bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, session)
	if err != nil {
		return err
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return err
	}
	if err = checkVolumeGrantNode(ctx, tx, node, generation, volume); err != nil {
		return err
	}
	if g.Mode == "" {
		g.Mode = "ro"
	}
	if g.Mode != "ro" && g.Mode != "rw" || g.Project == "" || g.Target == "" || g.InstanceID == "" {
		return ErrInvalid
	}
	var matches bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM volume_grant_placements WHERE
        project=? AND target=? AND instance_id=? AND agent=? AND generation=?)`, g.Project, g.Target, g.InstanceID, node, generation).Scan(&matches); err != nil {
		return err
	}
	if !matches {
		return ErrConflict
	}
	action := "volume.granted"
	detail := fmt.Sprintf("%s/%d %s", node, generation, volume)
	if remove {
		_, err = tx.ExecContext(ctx, "DELETE FROM volume_grants WHERE target=? AND agent=? AND generation=? AND volume=?", g.Target, node, generation, volume)
		action = "volume.revoked"
	} else {
		_, err = tx.ExecContext(ctx, `INSERT INTO volume_grants(target,agent,generation,volume,mode) VALUES(?,?,?,?,?)
        ON CONFLICT(target,agent,generation,volume) DO UPDATE SET mode=excluded.mode`, g.Target, node, generation, volume, g.Mode)
		detail += " " + g.Mode
	}
	if err != nil {
		return err
	}
	if err = addProjectAudit(ctx, tx, g.Project, action, actor, g.Target, detail); err != nil {
		return err
	}
	return tx.Commit()
}
