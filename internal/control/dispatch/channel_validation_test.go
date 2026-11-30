package dispatch_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxtanforge/moori/internal/control/dispatch"
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func TestReplyWaitsForPeerVerification(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		s := dispatch.Session{ValidatePeer: func(context.Context, agentwire.Peer) error {
			calls++
			if calls == 1 {
				return storage.ErrAgentVerificationUnavailable
			}
			return storage.ErrConflict
		}}
		_, err := s.Reply(t.Context(), agentwire.Peer{}, agentwire.Message{})
		if calls != 2 || !errors.Is(err, storage.ErrConflict) {
			t.Fatal("expected retry followed by immediate denial", calls, err)
		}
	})
}

func TestCancelPendingMessageVerification(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		s := dispatch.Session{ValidatePeer: func(context.Context, agentwire.Peer) error {
			return storage.ErrAgentVerificationUnavailable
		}}
		go func() {
			time.Sleep(50 * time.Millisecond)
			cancel()
		}()
		_, err := s.Reply(ctx, agentwire.Peer{}, agentwire.Message{})
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	})
}

func TestReplyResumesAfterSuccessfulVerification(t *testing.T) {
	store, err := storage.Open(t.Context(), filepath.Join(t.TempDir(), "db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.EnsureLocalExecutor(t.Context()); err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		s := dispatch.Session{Store: store, ValidatePeer: func(ctx context.Context, peer agentwire.Peer) error {
			calls++
			if calls < 3 {
				return storage.ErrAgentVerificationUnavailable
			}
			return store.ValidateAgent(ctx, peer.ID, peer.Generation)
		}}
		request, err := agentwire.Encode(agentwire.KindHeartbeat, struct{}{})
		if err != nil {
			t.Fatal(err)
		}
		reply, err := s.Reply(t.Context(), agentwire.Peer{ID: storage.LocalExecutorID, Generation: 1}, request)
		if err != nil || reply.Kind != agentwire.KindIdle || calls != 3 {
			t.Fatal("heartbeat did not resume after verification recovered", reply.Kind, calls, err)
		}
	})
}
