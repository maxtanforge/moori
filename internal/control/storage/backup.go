package storage

import (
	"context"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

const controlBackupID = 0x4d4f4f65

func BackupDatabase(ctx context.Context, source, destination string) error {
	err := sqlite.Backup(ctx, source, destination, controlApplicationID, controlBackupID, controlSchemaVersion)
	if hasFormat(err, previousControlID) {
		return sqlite.Backup(ctx, source, destination, previousControlID, previousBackupID, 4)
	}
	return err
}

func VerifyBackup(ctx context.Context, path string) error {
	err := sqlite.VerifyBackup(ctx, path, controlBackupID, controlSchemaVersion)
	if hasFormat(err, previousBackupID) {
		return sqlite.VerifyBackup(ctx, path, previousBackupID, 4)
	}
	return err
}
