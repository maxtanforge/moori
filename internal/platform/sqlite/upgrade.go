package sqlite

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
)

// UpgradeOnStartup keeps a reserved SQLite writer lock from format detection to
// commit. A separate read connection snapshots the last committed state, including WAL.
func UpgradeOnStartup(ctx context.Context, path string, targetID, targetVersion int, plan func(owner, version int) func(*sql.Tx) error) error {
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	uri, err := databaseURI(path)
	if err != nil {
		return err
	}
	uri.RawQuery = "mode=rw&_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=foreign_keys(OFF)&_pragma=trusted_schema(OFF)&_pragma=synchronous(FULL)"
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
	if (owner == 0 && version == 0) || (owner == targetID && version == targetVersion) {
		return nil
	}
	apply := plan(owner, version)
	if apply == nil {
		return &IdentityError{owner, version}
	}
	snapshot, err := saveUpgradeSnapshot(ctx, path, owner, version)
	if err != nil {
		return fmt.Errorf("save pre-upgrade database snapshot: %w", err)
	}
	slog.Info("saved pre-upgrade database snapshot", "path", snapshot, "old_format", owner, "old_schema", version)
	if err = apply(tx); err == nil {
		_, err = tx.ExecContext(ctx, fmt.Sprintf("PRAGMA application_id=%d; PRAGMA user_version=%d", targetID, targetVersion))
	}
	if err == nil {
		err = checkIntegrity(ctx, tx)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return fmt.Errorf("upgrade control database (pre-upgrade snapshot %q): %w", snapshot, err)
	}
	slog.Info("upgraded control database", "path", path, "schema", targetVersion)
	return nil
}

// Content-addressing lets a failed startup retry without accumulating identical
// backups, and keeps distinct snapshots if an operator changes the old database.
func saveUpgradeSnapshot(ctx context.Context, path string, owner, version int) (string, error) {
	var destination string
	err := withSnapshot(ctx, path, filepath.Dir(path), false, owner, version, func(stage string) error {
		if err := VerifyBackup(ctx, stage, owner, version); err != nil {
			return err
		}
		// Flush the standalone file before publishing its name and committing the live schema.
		file, err := os.OpenFile(stage, os.O_RDWR, 0)
		if err != nil {
			return err
		}
		err = errors.Join(file.Sync(), file.Close())
		if err != nil {
			return err
		}
		digest, err := fileDigest(stage)
		if err != nil {
			return err
		}
		destination = fmt.Sprintf("%s.pre-upgrade-%x.sqlite", path, digest)
		if err = os.Link(stage, destination); errors.Is(err, os.ErrExist) {
			info, err := os.Lstat(destination)
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() {
				return fmt.Errorf("invalid existing upgrade snapshot %q", destination)
			}
			existing, err := fileDigest(destination)
			if err != nil {
				return err
			}
			if !bytes.Equal(digest, existing) {
				return fmt.Errorf("existing upgrade snapshot %q has changed", destination)
			}
			if err := VerifyBackup(ctx, destination, owner, version); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		if runtime.GOOS != "windows" {
			dir, err := os.Open(filepath.Dir(destination))
			if err != nil {
				return err
			}
			defer dir.Close()
			return dir.Sync()
		}
		return nil
	})
	return destination, err
}

func fileDigest(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return nil, err
	}
	return h.Sum(nil), nil
}
