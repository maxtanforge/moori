package storage

import (
	"crypto/sha256"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/release"
	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

func TestUpgradeLocalExecutorIdentity(t *testing.T) {
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "control.db")
	previous := slices.Index(controlMigrations[:], localExecutorSchema)
	db, err := sqlite.Open(ctx, file, controlApplicationID, controlMigrations[:previous]...)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(err)
	fingerprint := sha256.Sum256([]byte("moori built-in executor v1"))
	_, err = db.Exec("INSERT INTO agent_certificates(agent,generation,fingerprint) VALUES('@local',1,?)", fingerprint[:])
	must(err)
	_, err = db.Exec(`INSERT INTO targets(id,project) VALUES('prod','app');
 INSERT INTO target_assignments VALUES('prod','@local',1);
 INSERT INTO service_credentials(id,token_hash,expires_ms) VALUES('ci',randomblob(32),9999999999999);
 INSERT INTO ci_node_grants VALUES('ci','@local',1);`)
	must(err)
	artifact, err := release.Compile(ctx, []byte("services: {web: {image: registry.example/app@sha256:"+strings.Repeat("1", 64)+"}}"), nil, nil, nil)
	must(err)
	_, err = db.Exec("INSERT INTO releases(project,id,digest,compose) VALUES('app','r1',?,?)", artifact.Digest(), artifact.Compose())
	must(err)
	old, err := artifact.Bind(release.Binding{Target: "prod", ConfigVersion: "1", HealthTimeout: time.Minute, ExternalNode: &release.NodeIdentity{Agent: previousLocalExecutorID, Generation: 1}})
	must(err)
	remote, err := old.RebindExternalNode(release.NodeIdentity{Agent: "local", Generation: 1})
	must(err)
	_, err = db.Exec(`INSERT INTO deployments(id,project,caller,request_key,target,release_id,digest,state,agent,generation) VALUES
 ('completed','app','ci','1','prod','r1',?,'succeeded','@local',1),
 ('pending','app','ci','2','prod','r1',?,'queued',NULL,NULL),
 ('old-remote','app','ci','3','prod','r1',?,'succeeded','local',1);`, old.Digest(), old.Digest(), remote.Digest())
	must(err)
	for _, id := range []string{"completed", "pending"} {
		_, err = db.Exec("INSERT INTO snapshots VALUES(?,?)", id, old.JSON())
		must(err)
	}
	_, err = db.Exec("INSERT INTO snapshots VALUES(?,?)", "old-remote", remote.JSON())
	must(err)
	must(db.Close())
	must(UpgradeForServe(ctx, file))
	s := openTestStore(t, file)
	must(s.EnsureLocalExecutor(ctx))
	var assigned, granted, archived string
	must(s.db.QueryRow("SELECT agent FROM target_assignments WHERE target='prod'").Scan(&assigned))
	must(s.db.QueryRow("SELECT agent FROM ci_node_grants WHERE credential='ci'").Scan(&granted))
	must(s.db.QueryRow("SELECT agent FROM deployments WHERE id='old-remote'").Scan(&archived))
	if assigned != "local" || granted != "local" || archived != retiredRemoteLocalID {
		t.Fatal(assigned, granted, archived)
	}
	var document, digest string
	must(s.db.QueryRow("SELECT p.document,d.digest FROM snapshots p JOIN deployments d ON d.id=p.deployment_id WHERE d.id='completed'").Scan(&document, &digest))
	if document != old.JSON() || digest != old.Digest() {
		t.Fatal("executed snapshot changed")
	}
	must(s.db.QueryRow("SELECT p.document,d.digest FROM snapshots p JOIN deployments d ON d.id=p.deployment_id WHERE d.id='pending'").Scan(&document, &digest))
	pending, err := release.ParseSnapshot(ctx, document, digest)
	must(err)
	if pending.ExternalNode().Agent != LocalExecutorID {
		t.Fatal(pending.ExternalNode())
	}
	_, err = s.db.Exec("UPDATE deployments SET state='canceled' WHERE id='pending'")
	must(err)
	if _, err = s.RequestRollback(ctx, RollbackRequest{ID: "bad-rollback", Source: "old-remote", Operator: "admin", Key: "bad-rollback", Note: "test"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("archived remote snapshot crossed into the built-in node: %v", err)
	}
	id, err := s.RequestRollback(ctx, RollbackRequest{ID: "rollback", Source: "completed", Operator: "admin", Key: "rollback", Note: "test"})
	must(err)
	must(s.db.QueryRow("SELECT p.document,d.digest FROM snapshots p JOIN deployments d ON d.id=p.deployment_id WHERE d.id=?", id).Scan(&document, &digest))
	restored, err := release.ParseSnapshot(ctx, document, digest)
	must(err)
	if restored.ExternalNode().Agent != LocalExecutorID {
		t.Fatal(restored.ExternalNode())
	}
}

func TestUpgradeLocalCollisionStopsBeforeWriting(t *testing.T) {
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "control.db")
	previous := slices.Index(controlMigrations[:], localExecutorSchema)
	db, err := sqlite.Open(ctx, file, controlApplicationID, controlMigrations[:previous]...)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("INSERT INTO agent_certificates(agent,generation,fingerprint) VALUES('local',1,randomblob(32)),('@local',1,randomblob(32))"); err != nil {
		t.Fatal(err)
	}
	if err = UpgradeForServe(ctx, file); err == nil || !strings.Contains(err.Error(), "remove the existing remote node named local before upgrading") {
		t.Fatalf("expected an actionable local collision, got %v", err)
	}
	var version int
	if err = db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != previous {
		t.Fatal(version, err)
	}
}
