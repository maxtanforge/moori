package main

import (
	"database/sql"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

func TestServeAutomaticallyUpgradesOldVolume(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "moori.db")
	initial, err := os.ReadFile("../../internal/control/storage/testdata/v0.2.1-schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	const oldID = 0x4d4f4f63
	db, err := sqlite.Open(ctx, path, oldID, string(initial))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close() // Keep the committed target in WAL while the snapshot is taken.
	if _, err = db.Exec("INSERT INTO targets(id,project) VALUES('live','project')"); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	args := []string{"-db", path, "-addr", ln.Addr().String(), "-local-execution=off", "-host-metrics=false"}
	// Stop startup at bind, after opening the upgraded store and before any workers run.
	for range 2 {
		var bind *net.OpError
		if err := serve(ctx, args); !errors.As(err, &bind) {
			t.Fatalf("serve stopped before bind: %v", err)
		}
	}
	snapshots, err := filepath.Glob(path + ".pre-upgrade-*.sqlite")
	if err != nil || len(snapshots) != 1 {
		t.Fatal(snapshots, err)
	}
	if err := sqlite.VerifyBackup(ctx, snapshots[0], oldID, 1); err != nil {
		t.Fatal(err)
	}
	var instance string
	if err := db.QueryRow("SELECT instance_id FROM targets WHERE id='live'").Scan(&instance); err != nil || instance == "" {
		t.Fatal(instance, err)
	}
	backup, err := sql.Open("sqlite", snapshots[0])
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	var project string
	if err = backup.QueryRow("SELECT project FROM targets WHERE id='live'").Scan(&project); err != nil || project != "project" {
		t.Fatal(project, err)
	}
}

func TestFailedStartupUpgradeRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "moori.db")
	initial, err := os.ReadFile("../../internal/control/storage/testdata/v0.2.1-schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	const oldID = 0x4d4f4f63
	db, err := sqlite.Open(t.Context(), path, oldID, string(initial))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("ALTER TABLE agent_credentials ADD COLUMN node_spki BLOB"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		err = serve(t.Context(), []string{"-db", path, "-host-metrics=false"})
		if err == nil || !strings.Contains(err.Error(), "duplicate column") {
			t.Fatalf("expected migration failure: %v", err)
		}
	}
	var owner, count int
	if err = db.QueryRow("PRAGMA application_id").Scan(&owner); err != nil || owner != oldID {
		t.Fatal(owner, err)
	}
	if err = db.QueryRow("SELECT count(*) FROM pragma_table_info('targets') WHERE name='instance_id'").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	files, err := filepath.Glob(path + ".pre-upgrade-*.sqlite")
	if err != nil || len(files) != 1 {
		t.Fatal(files, err)
	}
}
