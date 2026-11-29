package sqlite

import (
	"context"
	"database/sql"
	"fmt"
)

// UpgradeIdentity uses a dedicated connection while rebuilding referenced tables.
// An IMMEDIATE transaction fences writers, including simultaneous upgrades.
func UpgradeIdentity(ctx context.Context, path string, oldID, newID, newVersion int, apply func(*sql.Tx, int) error) error {
	uri, err := databaseURI(path)
	if err != nil {
		return err
	}
	uri.RawQuery = "mode=rw&_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=foreign_keys(OFF)&_pragma=synchronous(FULL)"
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
	if owner == newID && version == newVersion {
		return nil
	}
	if owner != oldID || version < 1 || version > newVersion {
		return &IdentityError{owner, version}
	}
	if err = apply(tx, version); err != nil {
		return err
	}
	var invalid string
	err = tx.QueryRowContext(ctx, "SELECT \"table\" FROM pragma_foreign_key_check LIMIT 1").Scan(&invalid)
	if err == nil {
		return fmt.Errorf("upgrade found an invalid foreign key in %s", invalid)
	}
	if err != sql.ErrNoRows {
		return err
	}
	if _, err = tx.ExecContext(ctx, fmt.Sprintf("PRAGMA application_id=%d; PRAGMA user_version=%d", newID, newVersion)); err != nil {
		return err
	}
	return tx.Commit()
}
