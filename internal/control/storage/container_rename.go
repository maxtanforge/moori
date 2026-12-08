package storage

import (
	"context"
	"database/sql"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

// Keep the identity needed to process a delayed receipt separate from the
// private edit payload, which is erased as soon as an operation is retired.
const containerRenameSchema = `
 CREATE TABLE container_renames (
 operation TEXT PRIMARY KEY REFERENCES node_operations(id) ON DELETE CASCADE,
 source_id TEXT NOT NULL, source_name TEXT NOT NULL, destination TEXT NOT NULL,
 replacement INTEGER NOT NULL
 );
 ALTER TABLE ci_container_targets ADD COLUMN rename_operation TEXT REFERENCES node_operations(id) ON DELETE SET NULL;
 ALTER TABLE container_webhooks ADD COLUMN rename_operation TEXT REFERENCES node_operations(id) ON DELETE SET NULL;
 CREATE INDEX ci_pending_rename ON ci_container_targets(rename_operation) WHERE rename_operation IS NOT NULL;
 CREATE INDEX webhook_pending_rename ON container_webhooks(rename_operation) WHERE rename_operation IS NOT NULL AND revoked=0;
`

const renameOwnsBindings = `(EXISTS(SELECT 1 FROM ci_container_targets b WHERE b.rename_operation=q.id)
 OR EXISTS(SELECT 1 FROM container_webhooks h WHERE h.rename_operation=q.id AND h.revoked=0))`

// During an uncertain outcome an administrator can explicitly rebind the
// original CI target, or revoke the affected webhook and create a new one.
// A late receipt can only move bindings still owned by the original operation.
func requireRenameNameAvailable(ctx context.Context, tx *sql.Tx, agent string, generation int64, name, rebindingTarget string) error {
	var busy bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM node_operations q JOIN container_renames r ON r.operation=q.id
 WHERE q.action='container.rename' AND q.agent=? AND q.generation=? AND ? IN (r.source_name,r.destination)
 AND (q.state IN ('queued','running') OR (q.state='uncertain' AND `+renameOwnsBindings+`
 AND NOT EXISTS(SELECT 1 FROM ci_container_targets b WHERE b.target=? AND b.rename_operation=q.id))))`, agent, generation, name, rebindingTarget).Scan(&busy)
	if err != nil {
		return err
	}
	if busy {
		return ErrTargetBusy
	}
	return nil
}

func reserveContainerRename(ctx context.Context, tx *sql.Tx, op nodeops.Operation, req nodeops.Request) error {
	for _, name := range []string{req.ExpectedName, req.Name} {
		if err := requireRenameNameAvailable(ctx, tx, op.Agent, op.Generation, name, ""); err != nil {
			return err
		}
	}
	var bound, busy bool
	err := tx.QueryRowContext(ctx, `SELECT
 EXISTS(SELECT 1 FROM ci_container_targets WHERE agent=?1 AND generation=?2 AND name=?3)
 OR EXISTS(SELECT 1 FROM container_webhooks WHERE agent=?1 AND generation=?2 AND name=?3 AND revoked=0),
 EXISTS(SELECT 1 FROM node_operations WHERE agent=?1 AND generation=?2 AND action='container.release'
 AND history_target IN (?3,?4) AND state IN ('queued','running','uncertain'))`,
		op.Agent, op.Generation, req.Name, req.ExpectedName).Scan(&bound, &busy)
	if err != nil {
		return err
	}
	if busy {
		return ErrTargetBusy
	}
	if bound {
		return ErrConflict
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO container_renames(operation,source_id,source_name,destination,replacement) VALUES(?,?,?,?,?)`, op.ID, req.Target, req.ExpectedName, req.Name, !req.Edit.Empty()); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE ci_container_targets SET rename_operation=? WHERE agent=? AND generation=? AND name=?`, op.ID, op.Agent, op.Generation, req.ExpectedName); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE container_webhooks SET rename_operation=? WHERE agent=? AND generation=? AND name=? AND revoked=0`, op.ID, op.Agent, op.Generation, req.ExpectedName)
	return err
}

func completeContainerRename(ctx context.Context, tx *sql.Tx, id string, result *nodeops.Result) error {
	var oldID, name string
	var replacement bool
	if err := tx.QueryRowContext(ctx, `SELECT source_id,destination,replacement FROM container_renames WHERE operation=?`, id).Scan(&oldID, &name, &replacement); err != nil {
		return err
	}
	c := result.Container
	if c == nil || c.Name != name {
		return ErrInvalid
	}
	sameInstance := c.FullID == oldID
	if replacement && sameInstance || !replacement && !sameInstance {
		return ErrInvalid
	}
	if err := (nodeops.Request{Action: nodeops.ContainerInspect, Target: c.FullID}).Validate(); err != nil {
		return ErrInvalid
	}
	if replacement {
		if _, err := tx.ExecContext(ctx, `UPDATE ci_declarations SET container_id=?
            WHERE container_id=? AND target IN (SELECT b.target FROM ci_container_targets b
              JOIN target_assignments a ON a.target=b.target AND a.agent=b.agent AND a.generation=b.generation
              WHERE b.rename_operation=?)`, c.FullID, oldID, id); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE ci_container_targets SET name=?,rename_operation=NULL,
 migration_container_id=CASE WHEN migration_container_id=? AND ? THEN '' ELSE migration_container_id END WHERE rename_operation=?`, name, oldID, replacement, id); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE container_webhooks SET name=?,rename_operation=NULL WHERE rename_operation=? AND revoked=0`, name, id)
	return err
}
