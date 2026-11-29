package storage

import (
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"log/slog"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

const previousControlID = 0x4d4f4f63
const previousBackupID = 0x4d4f4f62

//go:embed upgrade_ci_grants.sql
var upgradeCIGrants string

func hasFormat(err error, id int) bool {
	var mismatch *sqlite.IdentityError
	return errors.As(err, &mismatch) && mismatch.Owner == id && mismatch.Version >= 1 && mismatch.Version <= 4
}

func upgradeControl(ctx context.Context, path string, backup bool) error {
	return sqlite.UpgradeIdentity(ctx, path, previousControlID, controlApplicationID, 4, func(tx *sql.Tx, version int) error {
		if backup {
			snapshot := path + ".pre-0.3.1-" + rand.Text() + ".backup"
			if err := sqlite.Backup(ctx, path, snapshot, previousControlID, previousBackupID, 4); err != nil {
				return fmt.Errorf("create verified pre-upgrade backup: %w", err)
			}
			slog.Info("saved pre-upgrade control database backup", "path", snapshot)
		}
		// The original release chain applied these steps at versions 2, 3 and 4.
		steps := []string{indexes, agentIdentityHistory, agentVersionSchema}
		for _, step := range steps[version-1:] {
			if _, err := tx.ExecContext(ctx, step); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, upgradeCIGrants)
		return err
	})
}
