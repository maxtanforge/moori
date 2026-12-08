package dispatch

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func TestContactRefreshRetriesFailedWrites(t *testing.T) {
	ctx := t.Context()
	store, err := observability.Open(ctx, filepath.Join(t.TempDir(), "health.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service := Session{Health: store}
	peer := agentwire.Peer{ID: "agent", Generation: 1}
	start := time.Now()
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	retry := service.RefreshContact(canceled, peer, start)
	if want := start.Add(time.Second); !retry.Equal(want) {
		t.Fatalf("retry=%v want %v", retry, want)
	}
	next := service.RefreshContact(ctx, peer, retry)
	if want := retry.Add(15 * time.Second); !next.Equal(want) {
		t.Fatalf("next=%v want %v", next, want)
	}
	health, err := store.Health(ctx, peer.ID, peer.Generation, retry)
	if err != nil || health.Contact != "online" {
		t.Fatalf("contact=%s error=%v", health.Contact, err)
	}
}
