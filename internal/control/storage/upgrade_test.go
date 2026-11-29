package storage

import (
	"crypto/sha256"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

func oldControlFixture(t *testing.T, version int) (string, *sql.DB) {
	t.Helper()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "moori.db")
	initial, err := os.ReadFile("testdata/v0.2.1-schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	migrations := []string{string(initial), indexes, agentIdentityHistory, agentVersionSchema}
	db, err := sqlite.Open(ctx, path, previousControlID, migrations[:version]...)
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

func TestUpgradeReleasedControlDatabase(t *testing.T) {
	for _, tc := range []struct {
		name    string
		version int
	}{{"initial", 1}, {"0.1.1", 2}, {"0.2.1", 3}, {"development", 4}} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			path, old := oldControlFixture(t, tc.version)
			defer old.Close() // Keep committed WAL records live across the upgrade.
			s, err := Open(ctx, path)
			if err != nil {
				t.Fatal(err)
			}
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
				id, err := findCredential(ctx, s.db, hash, "app", target)
				if err != nil || id != "pipeline" {
					t.Fatal(id, err)
				}
			}
			for _, query := range []string{
				"SELECT count(*)=2 AND count(DISTINCT instance_id)=2 AND min(length(instance_id))=32 FROM targets",
				"SELECT count(*)=2 FROM project_audit WHERE action='target.registered'",
				"SELECT count(*)=1 FROM ci_credential_grants WHERE target='prod' AND can_publish=1",
				"SELECT count(*)=1 FROM ci_credential_grants WHERE target='stage' AND can_publish=0",
				"SELECT count(*)=1 FROM deployments WHERE id='d1' AND request_key='target/prod/run'",
				"SELECT count(*)=1 FROM deployments WHERE id='d2' AND request_key='target/stage/run'",
				"SELECT count(*)=1 FROM deployments WHERE id='d3' AND request_key='run'",
				"SELECT count(*)=1 FROM agent_credentials WHERE agent='edge' AND reported_version='' AND revoked=0",
				"SELECT count(*)=1 FROM target_assignments WHERE target='prod' AND agent='edge'",
				"SELECT count(*)=1 FROM registries WHERE hex(ciphertext)='1234'",
			} {
				var ok bool
				if err = s.db.QueryRow(query).Scan(&ok); err != nil || !ok {
					t.Fatal(query, err)
				}
			}
			if err = s.Close(); err != nil {
				t.Fatal(err)
			}
			if err = old.Close(); err != nil {
				t.Fatal(err)
			}
			reopened, err := Open(ctx, path)
			if err != nil {
				t.Fatal(err)
			}
			reopened.Close()
			files, err := filepath.Glob(path + ".pre-0.3.1-*.backup")
			if err != nil || len(files) != 1 {
				t.Fatal(files, err)
			}
			if err = VerifyBackup(ctx, files[0]); err != nil {
				t.Fatal(err)
			}
			restored := path + ".restored"
			if err = PrepareRestore(ctx, files[0], restored); err != nil {
				t.Fatal(err)
			}
			recovery, err := Open(ctx, restored)
			if err != nil {
				t.Fatal(err)
			}
			defer recovery.Close()
			var revoked bool
			if err = recovery.db.QueryRow("SELECT revoked FROM service_credentials WHERE id='pipeline'").Scan(&revoked); err != nil || !revoked {
				t.Fatal("restore barrier", err)
			}
		})
	}
}

func TestUpgradeFailurePreservesPreviousControlDatabase(t *testing.T) {
	path, old := oldControlFixture(t, 3)
	defer old.Close()
	if _, err := old.Exec(`CREATE TRIGGER fail_upgrade BEFORE UPDATE OF request_key ON deployments BEGIN SELECT RAISE(ABORT,'injected migration failure'); END;`); err != nil {
		t.Fatal(err)
	}
	_, err := Open(t.Context(), path)
	if err == nil || !strings.Contains(err.Error(), "injected migration failure") {
		t.Fatal(err)
	}
	for _, q := range []string{"SELECT application_id=1297043299 FROM pragma_application_id", "SELECT user_version=3 FROM pragma_user_version", "SELECT count(*)=1 FROM ci_credential_grants", "SELECT count(*)=1 FROM deployments WHERE request_key='run' AND id='d1'", "SELECT count(*)=1 FROM service_credentials WHERE project='app' AND target='prod'"} {
		var ok bool
		if err := old.QueryRow(q).Scan(&ok); err != nil || !ok {
			t.Fatal(q, err)
		}
	}
	if _, err := old.Exec("DROP TRIGGER fail_upgrade"); err != nil {
		t.Fatal(err)
	}
	s, err := Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	s.Close()
}
