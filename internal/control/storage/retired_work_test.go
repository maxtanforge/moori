package storage

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/deployment"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

func TestRetiredWorkReceiptRequiresOwnerAndDisposesOnce(t *testing.T) {
	s := openTestStore(t, filepath.Join(t.TempDir(), "control.db"))
	ctx := t.Context()
	_, _, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.db.Exec(`INSERT INTO targets(id,project) VALUES ('old','p');
 INSERT INTO deployments(id,project,caller,request_key,target,release_id,digest,state,execution_id,agent,generation) VALUES('d','p','caller','key','old','v','hash','succeeded','exec','edge',1);
 INSERT INTO node_operations(id,agent,generation,actor,action,request,mutation,state,created_ms,expires_ms) VALUES ('op','edge',1,'actor','read','{}',0,'succeeded',10,20);
 DELETE FROM deployments WHERE target='old';
 DELETE FROM node_operations WHERE id='op';
 DELETE FROM targets WHERE id='old';
 INSERT INTO targets(id,project,last_success) VALUES('old','p','new release');`)
	if err != nil {
		t.Fatal(err)
	}
	ev := Event{ID: "original-message", Execution: "exec", Agent: "wrong", Generation: 1, Sequence: 1, State: deployment.Succeeded}
	if err = s.ApplyEvent(ctx, ev); !errors.Is(err, ErrConflict) {
		t.Fatal("wrong node execution", err)
	}
	complete := func(agent string, g int64, id string) error {
		return s.CompleteNodeOperation(ctx, agent, g, id, nodeops.Failed, "private failure", nil, time.Now())
	}
	if err = complete("wrong", 1, "op"); !errors.Is(err, ErrConflict) {
		t.Fatal("wrong node operation", err)
	}
	if err = complete("edge", 1, "missing"); !errors.Is(err, ErrConflict) {
		t.Fatal("unknown operation", err)
	}
	ev.Agent = "edge"
	for range 2 {
		if err = s.ApplyEvent(ctx, ev); err != nil {
			t.Fatal(err)
		}
		if err = complete("edge", 1, "op"); !errors.Is(err, ErrRetiredReceipt) {
			t.Fatal(err)
		}
		if err = s.AcknowledgeOffer(ctx, "exec", "edge", 1); err != nil {
			t.Fatal(err)
		}
	}
	var audits int
	var lastSuccess string
	if err = s.db.QueryRow("SELECT count(*) FROM project_audit WHERE action='agent.retired_receipt' AND detail NOT LIKE '%private failure%'").Scan(&audits); err != nil || audits != 2 {
		t.Fatal(audits, err)
	}
	if err = s.db.QueryRow("SELECT last_success FROM targets WHERE id='old'").Scan(&lastSuccess); err != nil || lastSuccess != "new release" {
		t.Fatal("replacement target changed", lastSuccess, err)
	}
	_, gen, err := s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	ev.Generation = gen
	if err = s.ApplyEvent(ctx, ev); err != nil {
		t.Fatal("rotated node cannot drain ledger", err)
	}
	if err = complete("edge", gen, "op"); !errors.Is(err, ErrRetiredReceipt) {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("INSERT INTO agent_identity_history(agent,generation,retired_fingerprint) VALUES('edge',?,randomblob(32))", gen); err != nil {
		t.Fatal(err)
	}
	_, ev.Generation, err = s.IssueAgentCredential(ctx, "edge", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.ApplyEvent(ctx, ev); !errors.Is(err, ErrConflict) {
		t.Fatal("recreated node drained original ledger", err)
	}
	if err = complete("edge", ev.Generation, "op"); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
}

func TestRetiredOwnershipIsBounded(t *testing.T) {
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	_, err := s.db.Exec(`INSERT INTO retired_work(rowid,kind,work,agent,generation,project) VALUES(1,'operation','first','edge',1,''),(65537,'operation','latest','edge',1,'')`)
	if err != nil {
		t.Fatal(err)
	}
	var retained string
	if err = s.db.QueryRow("SELECT group_concat(work) FROM retired_work").Scan(&retained); err != nil || retained != "latest" {
		t.Fatal(retained, err)
	}
}

func TestRestoreDrainsUnknownOperationReceiptsBeforeInventory(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	for _, node := range []string{"edge", "other"} {
		if _, _, err := s.IssueAgentCredential(ctx, node, time.Hour); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.EnsureLocalExecutor(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.enterRecovery(ctx); err != nil {
		t.Fatal(err)
	}
	for _, node := range []string{"edge", "other", "new"} {
		if _, _, err := s.IssueAgentCredential(ctx, node, time.Hour); err != nil {
			t.Fatal(err)
		}
	}
	epoch, err := s.RecoveryEpoch(ctx)
	if err != nil {
		t.Fatal(err)
	}
	id := strings.Repeat("a", 32)
	complete := func(node, id string) error {
		return s.CompleteNodeOperation(ctx, node, 1, id, nodeops.Uncertain, "private details", nil, time.Now())
	}
	if err := complete(LocalExecutorID, strings.Repeat("c", 32)); !errors.Is(err, ErrRetiredReceipt) {
		t.Fatalf("local recovery: %v", err)
	}
	owned := strings.Repeat("e", 32)
	if _, err := s.db.Exec("INSERT INTO retired_work(kind,work,agent,generation,project) VALUES('operation',?,'other',1,'')", owned); err != nil {
		t.Fatal(err)
	}
	if err := complete("edge", owned); !errors.Is(err, ErrConflict) {
		t.Fatalf("known foreign receipt: %v", err)
	}
	if err := complete("new", id); !errors.Is(err, ErrConflict) {
		t.Fatalf("new node: %v", err)
	}
	if err := complete("edge", id); !errors.Is(err, ErrRetiredReceipt) {
		t.Fatalf("recovery: %v", err)
	}
	if err := complete("other", id); !errors.Is(err, ErrConflict) {
		t.Fatalf("wrong node: %v", err)
	}
	if err := s.RecordInventory(ctx, epoch, "edge", 1, nil, true); err != nil {
		t.Fatal(err)
	}
	if err := complete("edge", id); !errors.Is(err, ErrRetiredReceipt) {
		t.Fatalf("lost ACK: %v", err)
	}
	if err := complete("edge", strings.Repeat("b", 32)); !errors.Is(err, ErrConflict) {
		t.Fatalf("after inventory: %v", err)
	}
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM project_audit WHERE subject=? AND detail NOT LIKE '%private details%'", id).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

func TestRecoveryReceiptReplayAfterRotation(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	issue := func(agent string) int64 {
		t.Helper()
		_, gen, err := s.IssueAgentCredential(ctx, agent, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		return gen
	}
	issue("edge")
	if _, err := s.InitializeAdmin(ctx, "admin", "initial password", time.Hour); err != nil {
		t.Fatal(err)
	}
	if err := s.enterRecovery(ctx); err != nil {
		t.Fatal(err)
	}
	gen := issue("edge")
	id := strings.Repeat("f", 32)
	complete := func(agent string, generation int64, operation string, want error) {
		t.Helper()
		err := s.CompleteNodeOperation(ctx, agent, generation, operation, nodeops.Uncertain, "interrupted", nil, time.Now())
		if !errors.Is(err, want) {
			t.Fatalf("%s generation %d: got %v, want %v", agent, generation, err, want)
		}
	}
	complete("edge", gen, id, ErrRetiredReceipt)
	rotated := issue("edge")
	complete("edge", rotated, id, ErrRetiredReceipt)
	complete("edge", gen, id, ErrConflict)
	complete("edge", rotated, strings.Repeat("b", 32), ErrConflict)
	complete("other", issue("other"), id, ErrConflict)

	admin, err := s.LoginHuman(ctx, "admin", "initial password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteHumanAgent(ctx, admin, "edge", rotated); err != nil {
		t.Fatal(err)
	}
	complete("edge", issue("edge"), id, ErrConflict)
	var count int
	if err = s.db.QueryRow("SELECT count(*) FROM project_audit WHERE subject=? AND action='agent.recovery_operation_receipt'", id).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

func TestRecoveryOperationMigrationKeepsAlreadyRepairedPlacement(t *testing.T) {
	ctx := t.Context()
	s := openTestStore(t, filepath.Join(t.TempDir(), "db"))
	_, gen, err := s.IssueAgentCredential(ctx, "assigned", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.RegisterAssignedTarget(ctx, "project", "target", "assigned", gen); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.IssueAgentCredential(ctx, "docker-only", time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("INSERT INTO node_operations(id,agent,generation,actor,action,request,mutation,state,created_ms,expires_ms) VALUES('history','docker-only',1,'actor','read','{}',0,'succeeded',10,20)"); err != nil {
		t.Fatal(err)
	}
	if err = s.enterRecovery(ctx); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.IssueAgentCredential(ctx, "assigned", time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.IssueAgentCredential(ctx, "docker-only", time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.IssueAgentCredential(ctx, "new", time.Hour); err != nil {
		t.Fatal(err)
	}
	// These tables did not exist in v2 when the original backup was restored.
	if _, err = s.db.Exec("DROP TABLE recovery_operation_nodes; DROP TABLE recovery_operation_receipts;" + recoveryOperationSchema); err != nil {
		t.Fatal(err)
	}
	err = s.CompleteNodeOperation(ctx, "docker-only", 1, strings.Repeat("e", 32), nodeops.Uncertain, "unconfirmed", nil, time.Now())
	if !errors.Is(err, ErrRetiredReceipt) {
		t.Fatalf("restored Docker-only node: %v", err)
	}

	for _, tc := range []struct {
		node string
		want error
	}{{"new", ErrConflict}, {"assigned", ErrRetiredReceipt}} {
		err = s.CompleteNodeOperation(ctx, tc.node, gen, strings.Repeat("d", 32), nodeops.Uncertain, "unconfirmed", nil, time.Now())
		if !errors.Is(err, tc.want) {
			t.Fatalf("%s: %v", tc.node, err)
		}
	}
}
