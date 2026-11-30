package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

const legacyIndexes = `CREATE INDEX deployments_target_position ON deployments(target);
CREATE INDEX node_operations_generation_time ON node_operations(agent,generation,created_ms,id);`

func oldGrantFixture(t *testing.T, version int) (string, *sql.DB) {
	t.Helper()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "moori.db")
	initial, err := os.ReadFile("testdata/v0.2.1-schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	migrations := []string{string(initial), legacyIndexes, agentIdentityHistory, addReportedVersion}
	db, err := sqlite.Open(ctx, path, legacyControlID, migrations[:version]...)
	if err != nil {
		t.Fatal(err)
	}
	old := Store{db: db}
	if _, err = old.InitializeAdmin(ctx, "existing", "existing admin password", time.Hour); err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO targets(id,project) VALUES('prod','app'),('stage','app');
 INSERT INTO target_assignments VALUES('prod','edge',1);
 INSERT INTO agent_credentials(agent,generation,token_hash,expires_ms) VALUES('edge',1,zeroblob(32),9999999999999);
 INSERT INTO agent_certificates VALUES('edge',1,zeroblob(32));
 INSERT INTO registries(id,name,host,repository_prefix,ciphertext) VALUES('reg','registry','example.org','app',x'1234');`)
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256([]byte(servicePrefix + strings.Repeat("a", 43)))
	_, err = db.Exec(`INSERT INTO service_credentials VALUES ('pipeline','app','prod',?,9999999999999,0,1)`, hash[:])
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO ci_credential_grants VALUES('pipeline','app','stage',0);
 INSERT INTO deployments(id,project,caller,request_key,target,release_id,digest,state,credential_id) VALUES
 ('d1','app','service:pipeline','run','prod','v1','digest','succeeded','pipeline'),
 ('d2','app','service:pipeline','target/stage/run','stage','v1','digest','failed','pipeline'),
 ('d3','app','integration:hook','run','prod','v1','digest','succeeded','pipeline');`)
	if err != nil {
		t.Fatal(err)
	}
	return path, db
}

func TestMigrateOlderGrantsAndNodePairing(t *testing.T) {
	for version := 1; version <= 4; version++ {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			ctx := t.Context()
			src, old := oldGrantFixture(t, version)
			defer old.Close() // The migration must include committed rows still in the WAL.
			dest := filepath.Join(t.TempDir(), "moori.db")
			if err := MigrateDatabase(ctx, src, dest); err != nil {
				t.Fatal(err)
			}
			s, err := Open(ctx, dest)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			assertCurrentDatabaseObjects(t, s.db)
			admin, err := s.LoginHuman(ctx, "existing", "existing admin password", time.Hour)
			if err != nil {
				t.Fatal(err)
			}
			page, err := s.PageCIPipelineTokens(ctx, admin, "", "")
			if err != nil || len(page.Items) != 1 || len(page.Items[0].Grants) != 2 {
				t.Fatal(page, err)
			}
			hash := sha256.Sum256([]byte(servicePrefix + strings.Repeat("a", 43)))
			for _, target := range []string{"prod", "stage"} {
				if id, err := findCredential(ctx, s.db, hash, "app", target); err != nil || id != "pipeline" {
					t.Fatal(id, err)
				}
			}
			for _, q := range []string{
				"SELECT count(*)=1 FROM deployments WHERE id='d1' AND request_key='target/prod/run'",
				"SELECT count(*)=3 FROM deployments", "SELECT count(*)=2 FROM project_audit WHERE action='target.registered'",
				"SELECT hex(ciphertext)='1234' FROM registries WHERE id='reg'",
				"SELECT revoked=1 AND pairing_handoff=1 FROM agent_credentials WHERE agent='edge'",
			} {
				var ok bool
				if err := s.db.QueryRow(q).Scan(&ok); err != nil || !ok {
					t.Fatal(q, err)
				}
			}
			if err := s.ValidateAgent(ctx, "edge", 1); err == nil {
				t.Fatal("migrated node already enabled")
			}
			token, g, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
			if err != nil || g != 1 {
				t.Fatal(g, err)
			}
			if _, err = s.BindAgentCertificate(ctx, token, []byte("public"), []byte("cert")); err != nil {
				t.Fatal(err)
			}
			if id, gen, err := s.AuthenticateAgentCertificate(ctx, []byte("cert")); err != nil || id != "edge" || gen != 1 {
				t.Fatal(id, gen, err)
			}
			if _, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour); err != nil || gen != 2 {
				t.Fatal(gen, err)
			}
			var original int
			if err := old.QueryRow("PRAGMA application_id").Scan(&original); err != nil || original != legacyControlID {
				t.Fatal(original, err)
			}
			if err := MigrateDatabase(ctx, src, dest); !errors.Is(err, os.ErrExist) {
				t.Fatal("overwrote existing destination", err)
			}
			backup := filepath.Join(t.TempDir(), "backup.db")
			if err := BackupDatabase(ctx, dest, backup); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestMigrateReleasedGrantsFormat(t *testing.T) {
	ctx := t.Context()
	initial, err := os.ReadFile("testdata/v0.3-schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	for version := 1; version <= 4; version++ {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			src := filepath.Join(t.TempDir(), "old.db")
			steps := []string{string(initial), legacyIndexes, agentIdentityHistory, addReportedVersion}
			db, err := sqlite.Open(ctx, src, grantsControlID, steps[:version]...)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			_, err = db.Exec(`INSERT INTO targets(id,project,instance_id) VALUES ('prod','app','keep-me');
 INSERT INTO agent_credentials(agent,generation,token_hash,expires_ms,revoked) VALUES ('retired',7,zeroblob(32),9999999999999,1);
 INSERT INTO agent_certificates VALUES('retired',7,zeroblob(32));`)
			if err != nil {
				t.Fatal(err)
			}
			dest := filepath.Join(t.TempDir(), "new.db")
			if err = MigrateDatabase(ctx, src, dest); err != nil {
				t.Fatal(err)
			}
			s, err := Open(ctx, dest)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			assertCurrentDatabaseObjects(t, s.db)
			var instance string
			if err := s.db.QueryRow("SELECT instance_id FROM targets WHERE id='prod'").Scan(&instance); err != nil || instance != "keep-me" {
				t.Fatal(instance, err)
			}
			if _, gen, err := s.IssueAgentCredential(ctx, "retired", time.Hour); err != nil || gen != 8 {
				t.Fatal(gen, err)
			}
		})
	}
}

func TestMigrateFailsWithoutPublishing(t *testing.T) {
	ctx := context.Background()
	src, db := oldGrantFixture(t, 4)
	defer db.Close()
	if _, err := db.Exec("UPDATE deployments SET state='executing' WHERE id='d1'"); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "new.db")
	if err := MigrateDatabase(ctx, src, dest); err == nil || !strings.Contains(err.Error(), "drained") {
		t.Fatal(err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatal("partial destination", err)
	}
	if _, err := db.Exec("PRAGMA user_version=99"); err != nil {
		t.Fatal(err)
	}
	if err := MigrateDatabase(ctx, src, dest); err == nil {
		t.Fatal("accepted unknown schema")
	}
	if err := MigrateDatabase(ctx, src, src); !errors.Is(err, os.ErrExist) {
		t.Fatal("allowed same source and destination", err)
	}
}

func TestMigrationRejectsDamagedReferencesAndAllowsRetry(t *testing.T) {
	ctx := t.Context()
	source, db := oldGrantFixture(t, 3)
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, err = conn.ExecContext(ctx, `PRAGMA foreign_keys=OFF;
 INSERT INTO target_assignments(target,agent,generation) VALUES('missing-target','edge',1);`)
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "new.db")
	if err := MigrateDatabase(ctx, source, dest); err == nil || !strings.Contains(err.Error(), "foreign keys") {
		t.Fatal("accepted broken references", err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatal("published damaged target", err)
	}
	if _, err := conn.ExecContext(ctx, "DELETE FROM target_assignments WHERE target='missing-target'"); err != nil {
		t.Fatal(err)
	}
	if err := MigrateDatabase(ctx, source, dest); err != nil {
		t.Fatal("retry", err)
	}
}

func TestServeUpgradeCurrentLineageAndUnsupportedFiles(t *testing.T) {
	ctx := t.Context()
	for _, tc := range []struct {
		name           string
		owner, version int
		wantUpgrade    bool
	}{
		{"previous schema", controlApplicationID, 1, true},
		{"newer control schema", controlApplicationID, controlSchemaVersion + 1, false},
		{"newer legacy schema", legacyControlID, 5, false},
		{"other database", 12345, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "moori.db")
			db, err := sqlite.Open(ctx, path, tc.owner, controlMigrations[0])
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if _, err = db.Exec(fmt.Sprintf("PRAGMA user_version=%d", tc.version)); err != nil {
				t.Fatal(err)
			}
			err = UpgradeForServe(ctx, path)
			snapshots, globErr := filepath.Glob(path + ".pre-upgrade-*.sqlite")
			if globErr != nil {
				t.Fatal(globErr)
			}
			if tc.wantUpgrade {
				if err != nil || len(snapshots) != 1 {
					t.Fatal(err, snapshots)
				}
				if err = sqlite.VerifyBackup(ctx, snapshots[0], tc.owner, tc.version); err != nil {
					t.Fatal(err)
				}
				var columns int
				if err = db.QueryRow("SELECT count(*) FROM pragma_table_info('agent_credentials') WHERE name='pairing_handoff'").Scan(&columns); err != nil || columns != 1 {
					t.Fatal(columns, err)
				}
			} else {
				var mismatch *sqlite.IdentityError
				if !errors.As(err, &mismatch) || len(snapshots) != 0 {
					t.Fatal(err, snapshots)
				}
				var version int
				if err = db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != tc.version {
					t.Fatal(version, err)
				}
			}
		})
	}
}
