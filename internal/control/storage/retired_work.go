package storage

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"time"
)

//go:embed retired_work.sql
var retiredWorkSchema string

// ErrRetiredReceipt means the node operation's report was accounted for in
// the audit log. Dispatch should acknowledge without applying any side effects.
var ErrRetiredReceipt = errors.New("receipt belongs to retired work")

// disposeRetiredReceipt commits only a disposition, never a deployment result.
// A newer credential may drain the same logical node's ledger after rotation.
// Deletion/recreation of a node name breaks that lineage.
func disposeRetiredReceipt(ctx context.Context, tx *sql.Tx, kind, work, agent string, generation int64, report string) error {
	var ownerQuery string
	switch kind {
	case "execution":
		ownerQuery = "SELECT 'execution',execution_id,agent,generation,project FROM deployments WHERE execution_id=? AND agent=? AND generation<?"
	case "operation":
		ownerQuery = "SELECT 'operation',id,agent,generation,'' FROM node_operations WHERE id=? AND agent=? AND generation<? AND state<>'queued'"
	default:
		return ErrInvalid
	}
	// A rotation can precede pruning of older rows. Save their ownership using
	// the same format as the deletion triggers, in this receipt transaction.
	if _, err := tx.ExecContext(ctx, "INSERT INTO retired_work(kind,work,agent,generation,project) "+ownerQuery+" ON CONFLICT DO NOTHING", work, agent, generation); err != nil {
		return err
	}
	var row, original int64
	var project, disposition string
	err := tx.QueryRowContext(ctx, `SELECT rowid,generation,project,disposition FROM retired_work r
 WHERE kind=? AND work=? AND agent=? AND (generation=? OR (generation<? AND
 EXISTS (SELECT 1 FROM agent_certificates a WHERE a.agent=r.agent AND a.generation=?)
 AND NOT EXISTS (SELECT 1 FROM agent_identity_history h WHERE h.agent=r.agent
 AND h.retired_fingerprint IS NOT NULL AND h.generation>=r.generation AND h.generation<?)))
 ORDER BY generation DESC LIMIT 1`, kind, work, agent, generation, generation, generation, generation).Scan(&row, &original, &project, &disposition)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrConflict
	}
	if err != nil {
		return err
	}
	if disposition == "" {
		detail := fmt.Sprintf("%s %s, original generation %d, reporting generation %d", kind, report, original, generation)
		if _, err = tx.ExecContext(ctx, "UPDATE retired_work SET disposition=? WHERE rowid=?", detail, row); err != nil {
			return err
		}
		if err = addProjectAudit(ctx, tx, project, "agent.retired_receipt", "agent:"+agent, work, detail); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// Restore scope is captured before credentials are reissued. Keep unverified
// ledger observations separate from the ownership records of dispatched work.
const recoveryOperationSchema = `CREATE TABLE recovery_operation_nodes(
 epoch TEXT NOT NULL, agent TEXT NOT NULL, generation INTEGER NOT NULL,
 PRIMARY KEY(epoch,agent,generation)
);
CREATE TABLE recovery_operation_receipts(
 operation TEXT PRIMARY KEY, epoch TEXT NOT NULL, agent TEXT NOT NULL, generation INTEGER NOT NULL
);
INSERT INTO recovery_operation_nodes(epoch,agent,generation)
 SELECT r.epoch,a.agent,a.generation FROM recovery_state r CROSS JOIN agent_certificates a
 WHERE a.agent='@local' OR EXISTS (SELECT 1 FROM agent_credentials c
 WHERE c.agent=a.agent AND c.generation=a.generation AND c.recovery_pending=1)
 OR EXISTS(SELECT 1 FROM target_assignments ta JOIN targets t ON t.id=ta.target
 WHERE ta.agent=a.agent AND ta.generation=a.generation AND t.restore_epoch=r.epoch)
 OR EXISTS(SELECT 1 FROM node_operations o WHERE o.agent=a.agent AND o.generation=a.generation
 AND (o.restore_fenced=1 OR o.created_ms<unixepoch(r.created_at)*1000));`

// A restored snapshot cannot establish ownership of work issued after the
// backup. Record only that a restored node reported the ID. An observation
// never updates a Docker operation or a deployment.
func observeRecoveryOperation(ctx context.Context, tx *sql.Tx, id, agent string, generation int64, state string) error {
	if len(id) != 32 {
		return ErrConflict
	}
	if _, err := hex.DecodeString(id); err != nil {
		return ErrConflict
	}
	// Replaying an observed ID is safe after rotation within the same node
	// lineage. Recording a new observation still requires the restored generation.
	var existing bool
	var epoch string
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
 SELECT 1 FROM recovery_operation_receipts o
 WHERE o.operation=? AND o.agent=? AND o.generation<=?
 AND NOT EXISTS (SELECT 1 FROM agent_identity_history h WHERE h.agent=o.agent
 AND h.retired_fingerprint IS NOT NULL AND h.generation>=o.generation AND h.generation<?)
 ), coalesce((SELECT r.epoch FROM recovery_state r JOIN recovery_operation_nodes n ON n.epoch=r.epoch
 WHERE n.agent=? AND n.generation=?),'')
 WHERE `+activeOperationNode+`
 AND NOT EXISTS(SELECT 1 FROM node_operations WHERE id=?)
 AND NOT EXISTS(SELECT 1 FROM retired_work WHERE kind='operation' AND work=?)`,
		id, agent, generation, generation, agent, generation, agent, generation, time.Now().UnixMilli(), id, id).Scan(&existing, &epoch)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrConflict
	}
	if err != nil {
		return err
	}
	if existing {
		return tx.Commit()
	}
	if epoch == "" {
		return ErrConflict
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO recovery_operation_receipts(operation,epoch,agent,generation)
 SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM recovery_inventory_complete WHERE epoch=? AND agent=? AND generation=?)
 ON CONFLICT(operation) DO NOTHING`, id, epoch, agent, generation, epoch, agent, generation)
	if err := expectOne(res, err, ErrConflict); err != nil {
		return err
	}
	detail := fmt.Sprintf("Unverified post-backup operation receipt, state %s, generation %d, recovery %s", state, generation, epoch)
	if err := addProjectAudit(ctx, tx, "", "agent.recovery_operation_receipt", "agent:"+agent, id, detail); err != nil {
		return err
	}
	return tx.Commit()
}
