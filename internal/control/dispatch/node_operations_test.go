package dispatch_test

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func TestNodeOperationResultWithoutKnownOwnerIsRejected(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "control.db")
	store, err := storage.Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.EnsureLocalExecutor(ctx); err != nil {
		t.Fatal(err)
	}
	session := dispatch.Session{Store: store, ValidatePeer: func(ctx context.Context, peer agentwire.Peer) error {
		return store.ValidateAgent(ctx, peer.ID, peer.Generation)
	}}
	peer := agentwire.Peer{ID: storage.LocalExecutorID, Generation: 1}
	id := strings.Repeat("a", 32)
	report, err := agentwire.Encode(agentwire.KindNodeOperationResult, agentwire.NodeOperationResult{
		ID: id, State: nodeops.Succeeded, Result: &nodeops.Result{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if reply, err := session.Reply(ctx, peer, report); err == nil || reply.Kind == agentwire.KindNodeOperationResultAck {
		t.Fatal("unknown operation acknowledged", err)
	}
	// Prune a previously owned result, then replay through the same message handler.
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`INSERT INTO node_operations(id,agent,generation,actor,action,request,mutation,state,created_ms,expires_ms) VALUES (?,?,1,'actor','read','{}',0,'succeeded',10,20)`, id, peer.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("DELETE FROM node_operations WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		reply, err := session.Reply(ctx, peer, report)
		var ack agentwire.Ack
		if err != nil || agentwire.Decode(reply, agentwire.KindNodeOperationResultAck, &ack) != nil || ack.ID != id {
			t.Fatalf("retired operation ack %v, %v", ack, err)
		}
	}
	poll, err := agentwire.Encode(agentwire.KindNodeOperationPoll, struct{}{})
	if err != nil {
		t.Fatal(err)
	}
	reply, err := session.Reply(ctx, peer, poll)
	if err != nil || reply.Kind != agentwire.KindIdle {
		t.Fatalf("poll returned %q, err = %v", reply.Kind, err)
	}
}
