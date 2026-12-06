package sqlite

import (
	"context"
	"database/sql"
	"fmt"
)

// MigrateCopy transforms a private snapshot, validates it, and publishes a new
// live-format file. Only the staging connection disables foreign keys while
// referenced tables are rebuilt. Publication checks every foreign key again.
func MigrateCopy(ctx context.Context, source, destination string, standalone bool, sourceID, sourceMax, destID, destVersion int, apply func(*sql.Tx, int) error) error {
	if standalone {
		if err := VerifyBackup(ctx, source, sourceID, sourceMax); err != nil {
			return err
		}
	}
	return publishSnapshot(ctx, source, destination, standalone, sourceID, sourceMax, func(stage string) error {
		uri, err := databaseURI(stage)
		if err != nil {
			return err
		}
		uri.RawQuery = "mode=rw&_pragma=journal_mode(DELETE)&_pragma=foreign_keys(OFF)&_pragma=trusted_schema(OFF)&_pragma=synchronous(FULL)"
		db, err := sql.Open("sqlite", uri.String())
		if err != nil {
			return err
		}
		defer db.Close()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		var owner, version int
		if err = tx.QueryRowContext(ctx, "PRAGMA application_id").Scan(&owner); err != nil {
			return err
		}
		if err = tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
			return err
		}
		if owner != sourceID || version < 1 || version > sourceMax {
			return &IdentityError{owner, version}
		}
		if err = apply(tx, version); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, fmt.Sprintf("PRAGMA application_id=%d; PRAGMA user_version=%d", destID, destVersion)); err != nil {
			return err
		}
		return tx.Commit()
	}, destID, destVersion)
}
