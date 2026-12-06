package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	_ "embed"

	"github.com/maxtanforge/moori/internal/core/release"
)

// LocalExecutorID cannot be registered through the remote enrollment APIs.
// It has no bearer credential and is used only by the in-process executor.
const LocalExecutorID = "local"

//go:embed local_executor_migration.sql
var localExecutorSchema string

const previousLocalExecutorID = "@local"
const retiredRemoteLocalID = "@retired-remote-local"

// Only undispatched snapshots may be rewritten. Historical snapshot bytes and
// their digests are evidence also held by the local execution ledger.
func migrateLocalExecutorSnapshots(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT d.id,d.digest,s.document,json_extract(s.document,'$.external_node.agent')
 FROM deployments d JOIN snapshots s ON s.deployment_id=d.id
 WHERE d.state='queued' AND d.execution_id IS NULL
   AND json_extract(s.document,'$.external_node.agent') IN (?,?)`, previousLocalExecutorID, LocalExecutorID)
	if err != nil {
		return err
	}
	defer rows.Close()
	type entry struct {
		id       string
		snapshot release.Snapshot
	}
	var pending []entry
	for rows.Next() {
		var id, digest, document, agent string
		if err = rows.Scan(&id, &digest, &document, &agent); err != nil {
			return err
		}
		snapshot, err := release.ParseSnapshot(ctx, document, digest)
		if err != nil {
			return err
		}
		node := snapshot.ExternalNode()
		if agent == previousLocalExecutorID {
			node.Agent = LocalExecutorID
		} else {
			node.Agent = retiredRemoteLocalID
		}
		snapshot, err = snapshot.RebindExternalNode(node)
		if err != nil {
			return err
		}
		pending = append(pending, entry{id, snapshot})
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	for _, item := range pending {
		if _, err = tx.ExecContext(ctx, "UPDATE snapshots SET document=? WHERE deployment_id=?", item.snapshot.JSON(), item.id); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE deployments SET digest=? WHERE id=?", item.snapshot.Digest(), item.id); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) EnsureLocalExecutor(ctx context.Context) error {
	fingerprint := sha256.Sum256([]byte("moori built-in executor v1"))
	return s.bindAgent(ctx, LocalExecutorID, 1, fingerprint)
}

func (s *Store) HasLocalExecutor(ctx context.Context) (bool, error) {
	var exists bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM agent_certificates WHERE agent=?)`, LocalExecutorID).Scan(&exists)
	return exists, err
}
