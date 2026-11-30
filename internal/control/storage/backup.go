package storage

import (
	"context"
	"errors"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

const controlBackupID = 0x4d4f4f67

type controlFormat struct {
	live, backup, maxVersion int
}

var supportedControlFormats = [...]controlFormat{
	{controlApplicationID, controlBackupID, controlSchemaVersion},
	{grantsControlID, 0x4d4f4f65, 4},
	{legacyControlID, 0x4d4f4f62, 4},
}

// Format probing only retries identity mismatches. Propagate validation, schema
// version, or migration errors immediately once the owner has matched.
func withControlFormat(backup bool, run func(controlFormat) error) error {
	var mismatch *sqlite.IdentityError
	for _, f := range supportedControlFormats {
		id := f.live
		if backup {
			id = f.backup
		}
		err := run(f)
		if !errors.As(err, &mismatch) || mismatch.Owner == id {
			return err
		}
	}
	return mismatch
}

func BackupDatabase(ctx context.Context, source, destination string) error {
	return withControlFormat(false, func(f controlFormat) error {
		return sqlite.Backup(ctx, source, destination, f.live, f.backup, f.maxVersion)
	})
}

func VerifyBackup(ctx context.Context, path string) error {
	return withControlFormat(true, func(f controlFormat) error {
		return sqlite.VerifyBackup(ctx, path, f.backup, f.maxVersion)
	})
}
