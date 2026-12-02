package storage

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"time"
)

//go:embed ci_node_grants.sql
var ciNodeGrantSchema string

type CINodeGrant struct {
	Node       string `json:"node"`
	Generation int64  `json:"generation"`
}

func requireCINodeGrant(ctx context.Context, q queryRower, token, node string) (string, int64, error) {
	hash, err := credentialHash(token)
	if err != nil {
		return "", 0, err
	}
	var id string
	var gen int64
	err = q.QueryRowContext(ctx, `SELECT c.id,g.generation FROM service_credentials c
 JOIN ci_node_grants g ON g.credential=c.id JOIN agent_certificates a ON a.agent=g.agent AND a.generation=g.generation
 WHERE c.token_hash=? AND c.revoked=0 AND c.expires_ms>? AND g.agent=?`, hash[:], time.Now().UnixMilli(), node).Scan(&id, &gen)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrForbidden
	}
	return id, gen, err
}

func grantCINode(ctx context.Context, tx *sql.Tx, actor, id string, g CINodeGrant) error {
	if g.Node == "" || g.Generation <= 0 {
		return ErrInvalid
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO ci_node_grants(credential,agent,generation)
 SELECT ?,agent,generation FROM agent_certificates WHERE agent=? AND generation=?
 ON CONFLICT(credential,agent) DO UPDATE SET generation=excluded.generation`, id, g.Node, g.Generation)
	if err = expectOne(res, err, ErrConflict); err != nil {
		return err
	}
	return addProjectAudit(ctx, tx, "", "ci_credential.node_granted", actor, id, fmt.Sprintf("%s / %d", g.Node, g.Generation))
}

func (s *Store) SetCINodeGrant(ctx context.Context, session, id string, g CINodeGrant, remove bool) error {
	if g.Node == "" || g.Generation <= 0 {
		return ErrInvalid
	}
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
	var active bool
	if err = tx.QueryRowContext(ctx, "SELECT revoked=0 AND expires_ms>? FROM service_credentials WHERE id=?", time.Now().UnixMilli(), id).Scan(&active); err != nil {
		return err
	}
	if !remove {
		if !active {
			return ErrConflict
		}
		if err = grantCINode(ctx, tx, actor, id, g); err != nil {
			return err
		}
		return tx.Commit()
	}
	res, err := tx.ExecContext(ctx, "DELETE FROM ci_node_grants WHERE credential=? AND agent=? AND generation=?", id, g.Node, g.Generation)
	if err = expectOne(res, err, ErrConflict); err != nil {
		return err
	}
	const reason = "Node authorization was revoked before dispatch."
	if _, err = tx.ExecContext(ctx, `UPDATE node_operations SET state='failed',request=CASE WHEN action='container.create' THEN '{}' ELSE request END,error=? WHERE state='queued' AND agent=? AND generation=? AND id IN (SELECT operation FROM ci_container_deliveries WHERE credential=?)`, reason, g.Node, g.Generation, id); err != nil {
		return err
	}
	const queued = ` FROM deployments d LEFT JOIN target_assignments a ON a.target=d.target WHERE d.state='queued' AND d.credential_id=? AND coalesce(d.ci_agent,a.agent)=? AND coalesce(d.ci_generation,a.generation)=?`
	if _, err = tx.ExecContext(ctx, `INSERT INTO deployment_audit(deployment_id,state,reason) SELECT d.id,'failed',?`+queued, reason, id, g.Node, g.Generation); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE deployments SET state='failed',last_reason=? WHERE id IN (SELECT d.id`+queued+")", reason, id, g.Node, g.Generation); err != nil {
		return err
	}
	if err = addProjectAudit(ctx, tx, "", "ci_credential.node_revoked", actor, id, fmt.Sprintf("%s / %d", g.Node, g.Generation)); err != nil {
		return err
	}
	return tx.Commit()
}
