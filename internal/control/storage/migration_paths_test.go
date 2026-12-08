package storage

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

func TestUpgradeScopesExistingContainerBindingsToRegistryHost(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "control.db")
	db, err := sqlite.Open(ctx, path, controlApplicationID, controlMigrations[:4]...)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
INSERT INTO targets(id,project) VALUES('prod','team');
INSERT INTO ci_container_targets(target,agent,generation,name,repository,registry_id,migration_container_id)
 VALUES('prod','edge',1,'web','registry.example:5000/old/web','reg-a','old-pin');
INSERT INTO container_webhooks(id,token_hash,actor,agent,generation,name,repository,project,target,registry_id)
 VALUES('hook',zeroblob(32),'admin','edge',1,'web','registry.example:5000/old/web','','','reg-b');`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	if err := UpgradeForServe(ctx, path); err != nil {
		t.Fatal(err)
	}
	s := openTestStore(t, path)
	var ciHost, hookHost, ciCredential, hookCredential, pin string
	err = s.db.QueryRow(`SELECT c.repository,h.repository,c.registry_id,h.registry_id,c.migration_container_id
 FROM ci_container_targets c JOIN container_webhooks h ON h.name=c.name WHERE c.target='prod' AND h.id='hook'`).
		Scan(&ciHost, &hookHost, &ciCredential, &hookCredential, &pin)
	if err != nil || ciHost != "registry.example:5000" || hookHost != ciHost || ciCredential != "reg-a" || hookCredential != "reg-b" || pin != "" {
		t.Fatalf("migrated bindings: %q %q %q %q %q, err=%v", ciHost, hookHost, ciCredential, hookCredential, pin, err)
	}
}

func TestUpgradePreservesReviewedNodeOperations(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sqlite.Open(ctx, path, controlApplicationID, controlMigrations[:controlSchemaVersion-2]...)
	if err != nil {
		t.Fatal(err)
	}
	_, insertErr := db.Exec(`
 INSERT INTO targets(id,project) VALUES('prod','app');
 INSERT INTO node_operations(id,agent,generation,actor,action,request,mutation,state,created_ms,expires_ms)
 VALUES('operation','local',1,'user','container.release','{}',1,'uncertain',1,2);
 INSERT INTO project_audit(project,action,actor,subject,detail)
 VALUES('app','ci_binding.operation_reviewed','admin','operation','checked');
 `)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if insertErr != nil {
		t.Fatal(insertErr)
	}
	if err := UpgradeForServe(ctx, path); err != nil {
		t.Fatal(err)
	}
	s := openTestStore(t, path)
	var reviewed bool
	err = s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM node_operation_reviews WHERE operation='operation' AND project='app')`).Scan(&reviewed)
	if err != nil || !reviewed {
		t.Fatalf("backfill missing: %v", err)
	}
}

func TestControlUpgradeRemovesAgentTasksAndKeepsInstallation(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "previous.db")
	db, err := sqlite.Open(ctx, path, controlApplicationID, controlMigrations[:controlSchemaVersion-1]...)
	if err != nil {
		t.Fatal(err)
	}
	_, insertErr := db.Exec(`
 INSERT INTO agent_installations VALUES('edge',1,'{"container_id":"old"}','session',1);
 INSERT INTO agent_upgrades VALUES('old-task','edge',1,'{}',1);
 `)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if insertErr != nil {
		t.Fatal(insertErr)
	}
	if err := UpgradeForServe(ctx, path); err != nil {
		t.Fatal(err)
	}
	s := openTestStore(t, path)
	var installations, upgrades int
	err = s.db.QueryRow(`SELECT (SELECT count(*) FROM agent_installations WHERE agent='edge'),
   (SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='agent_upgrades')`).Scan(&installations, &upgrades)
	if err != nil || installations != 1 || upgrades != 0 {
		t.Fatalf("installations=%d upgrade tables=%d err=%v", installations, upgrades, err)
	}
}

func TestMaintenanceOpenRequiresServeUpgrade(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "live.db")
	db, err := sqlite.Open(ctx, path, controlApplicationID, controlMigrations[0])
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if s, err := Open(ctx, path); err == nil {
		s.Close()
		t.Fatal("maintenance command upgraded database")
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 1 {
		t.Fatal(version, err)
	}
}

func assertCurrentDatabaseObjects(t *testing.T, migrated *sql.DB) {
	t.Helper()
	fresh := openTestStore(t, filepath.Join(t.TempDir(), "reference.db"))
	objects := func(db *sql.DB) string {
		var names string
		err := db.QueryRow(`SELECT group_concat(type||':'||name, char(10) ORDER BY type,name)
FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'`).Scan(&names)
		if err != nil {
			t.Fatal(err)
		}
		return names
	}
	if got, want := objects(migrated), objects(fresh.db); got != want {
		t.Fatalf("migrated database objects differ from fresh schema\ngot:\n%s\nwant:\n%s", got, want)
	}
}

func TestMigrateCurrentLineageVolume(t *testing.T) {
	ctx := t.Context()
	for v := 1; v <= controlSchemaVersion; v++ {
		t.Run(fmt.Sprintf("v%d", v), func(t *testing.T) {
			src := filepath.Join(t.TempDir(), "source.db")
			db, err := sqlite.Open(ctx, src, controlApplicationID, controlMigrations[:v]...)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if _, err = db.Exec("INSERT INTO targets(id,project) VALUES('saved','project')"); err != nil {
				t.Fatal(err)
			}
			dest := filepath.Join(t.TempDir(), "new.db")
			if err = MigrateDatabase(ctx, src, dest); err != nil {
				t.Fatal(err)
			}
			var before int
			if err = db.QueryRow("PRAGMA user_version").Scan(&before); err != nil || before != v {
				t.Fatal(before, err)
			}
			if err = UpgradeForServe(ctx, src); err != nil {
				t.Fatal(err)
			}
			for _, path := range []string{src, dest} {
				s := openTestStore(t, path)
				assertCurrentDatabaseObjects(t, s.db)
				var project string
				if err = s.db.QueryRow("SELECT project FROM targets WHERE id='saved'").Scan(&project); err != nil || project != "project" {
					t.Fatal(project, err)
				}
			}
		})
	}
}

func TestRestoreEarlierBackupWithOutstandingWork(t *testing.T) {
	ctx := t.Context()
	for _, tc := range []struct {
		live, backup int
		schema       string
	}{
		{legacyControlID, 0x4d4f4f62, "testdata/v0.2.1-schema.sql"},
		{grantsControlID, 0x4d4f4f65, "testdata/v0.3-schema.sql"},
		{controlApplicationID, controlBackupID, ""},
	} {
		t.Run(fmt.Sprintf("%x", tc.backup), func(t *testing.T) {
			initial := controlMigrations[0]
			if tc.schema != "" {
				b, err := os.ReadFile(tc.schema)
				if err != nil {
					t.Fatal(err)
				}
				initial = string(b)
			}
			dir := t.TempDir()
			src, backup, dest := filepath.Join(dir, "live.db"), filepath.Join(dir, "backup.db"), filepath.Join(dir, "restore.db")
			db, err := sqlite.Open(ctx, src, tc.live, initial)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			_, err = db.Exec(`INSERT INTO targets(id,project) VALUES('live','p');
INSERT INTO deployments(id,project,caller,request_key,target,release_id,digest,state) VALUES('d','p','human','key','live','r','digest','executing');
INSERT INTO target_slots VALUES('live','d')`)
			if err != nil {
				t.Fatal(err)
			}
			if err = sqlite.Backup(ctx, src, backup, tc.live, tc.backup, 1); err != nil {
				t.Fatal(err)
			}
			if err = VerifyBackup(ctx, backup); err != nil {
				t.Fatal(err)
			}
			if err = PrepareRestore(ctx, backup, dest); err != nil {
				t.Fatal(err)
			}
			s, err := Open(ctx, dest)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			var state string
			var locked bool
			if err = s.db.QueryRow("SELECT state, EXISTS(SELECT 1 FROM target_slots WHERE deployment_id='d') FROM deployments WHERE id='d'").Scan(&state, &locked); err != nil || state != "reconciling" || !locked {
				t.Fatal(state, locked, err)
			}
			if epoch, err := s.RecoveryEpoch(ctx); err != nil || epoch == "" {
				t.Fatal(epoch, err)
			}
			if err = sqlite.VerifyBackup(ctx, backup, tc.backup, 1); err != nil {
				t.Fatal(err)
			}
		})
	}
}
