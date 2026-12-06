package storage

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

// Released control formats. Backup and Agent ledger IDs are intentionally distinct.
const legacyControlID = 0x4d4f4f63
const grantsControlID = 0x4d4f4f64

//go:embed migrate_grants.sql
var migratePrimaryGrants string

const addReportedVersion = "ALTER TABLE agent_credentials ADD COLUMN reported_version TEXT NOT NULL DEFAULT ''"

func MigrateDatabase(ctx context.Context, source, destination string) error {
	return withControlFormat(false, func(f controlFormat) error {
		return sqlite.MigrateCopy(ctx, source, destination, false, f.live, f.maxVersion, controlApplicationID, controlSchemaVersion, func(tx *sql.Tx, version int) error {
			return upgradeControlSchema(ctx, tx, f.live, version, false)
		})
	})
}

func requireDrainedControl(ctx context.Context, tx *sql.Tx) error {
	// An old worker must never resume a mutation after the operator switches control planes.
	var busy bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM deployments WHERE state NOT IN ('succeeded','failed','canceled','abandoned'))
 OR EXISTS(SELECT 1 FROM target_slots) OR EXISTS(SELECT 1 FROM node_operations WHERE state IN ('queued','running'))`).Scan(&busy); err != nil {
		return err
	}
	if busy {
		return errors.New("migration requires drained deployments and node operations; reconcile outstanding work on the old service first")
	}
	return requireRecoveryComplete(ctx, tx)
}

// The legacy conversion produces the current lineage's initial schema. All
// later steps are shared by startup, offline copies, and backup recovery.
func upgradeControlSchema(ctx context.Context, tx *sql.Tx, owner, version int, restoring bool) error {
	legacy := owner != controlApplicationID
	if legacy {
		if !restoring {
			if err := requireDrainedControl(ctx, tx); err != nil {
				return err
			}
		}
		if err := convertLegacyControl(ctx, tx, owner, version); err != nil {
			return err
		}
		version = 1
	}
	for _, step := range controlMigrations[version:] {
		if step == localExecutorSchema {
			var conflict bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM agent_certificates WHERE agent='local')
 OR EXISTS(SELECT 1 FROM agent_credentials WHERE agent='local')`).Scan(&conflict); err != nil {
				return err
			}
			if conflict {
				return errors.New("remove the existing remote node named local before upgrading")
			}
			if _, err := tx.ExecContext(ctx, "PRAGMA defer_foreign_keys=ON"); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, step); err != nil {
			return err
		}
		if step == localExecutorSchema {
			if err := migrateLocalExecutorSnapshots(ctx, tx); err != nil {
				return err
			}
		}
	}
	if legacy && !restoring {
		_, err := tx.ExecContext(ctx, `UPDATE agent_credentials SET
 pairing_handoff=(revoked=0 AND recovery_pending=0 AND expires_ms>unixepoch('subsec')*1000),
 revoked=1, reported_version='';
 DELETE FROM human_sessions;
 DELETE FROM agent_enrollment_tokens;
 DELETE FROM node_operation_capabilities;
 INSERT INTO project_audit(project,action,actor,subject,detail) VALUES('','database.migrated','local','control','schema upgrade');`)
		return err
	}
	return nil
}

func convertLegacyControl(ctx context.Context, tx *sql.Tx, id, version int) error {
	// Both old lineages appended reported_version at v4 and node history at v3.
	if version < 3 {
		if _, err := tx.ExecContext(ctx, agentIdentityHistory); err != nil {
			return err
		}
	}
	if version < 4 {
		if _, err := tx.ExecContext(ctx, addReportedVersion); err != nil {
			return err
		}
	}
	if id == legacyControlID {
		if _, err := tx.ExecContext(ctx, migratePrimaryGrants); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE agent_credentials ADD COLUMN reported_capabilities TEXT NOT NULL DEFAULT '[]';
 ALTER TABLE agent_credentials ADD COLUMN enrollment_until_ms INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE agent_credentials ADD COLUMN node_spki BLOB;
 ALTER TABLE agent_credentials ADD COLUMN node_certificate BLOB;`); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, indexes+"\n"+retiredWorkSchema)
	return err
}

// UpgradeForServe runs only after the service owns the data directory.
func UpgradeForServe(ctx context.Context, path string) error {
	return sqlite.UpgradeOnStartup(ctx, path, controlApplicationID, controlSchemaVersion, func(owner, version int) func(*sql.Tx) error {
		for _, f := range supportedControlFormats {
			if owner == f.live && version >= 1 && version <= f.maxVersion {
				return func(tx *sql.Tx) error { return upgradeControlSchema(ctx, tx, owner, version, false) }
			}
		}
		return nil
	})
}
