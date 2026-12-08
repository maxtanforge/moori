package session

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/release"
	"github.com/maxtanforge/moori/internal/node/ledger"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

type installationTestChannel struct{ scriptChannel }

func (*installationTestChannel) Capabilities() []string { return []string{nodecaps.AgentIdentity} }

func TestInstallationPrecedesTaskPolling(t *testing.T) {
	for _, tc := range []struct {
		name  string
		ready bool
		want  []string
	}{
		{"container", true, []string{agentwire.KindHeartbeat, agentwire.KindInstallation, agentwire.KindPoll}},
		{"temporarily unavailable", false, []string{agentwire.KindHeartbeat, agentwire.KindHeartbeat, agentwire.KindHeartbeat}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			book, err := ledger.Open(ctx, filepath.Join(t.TempDir(), "node.db"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = book.Close() })
			idle, _ := agentwire.Encode(agentwire.KindIdle, struct{}{})
			ack, _ := agentwire.Encode(agentwire.KindInstallationAck, struct{}{})
			ch := &installationTestChannel{scriptChannel{replies: []agentwire.Message{idle, idle}}}
			if tc.ready {
				ch.replies[1] = ack
			}
			c := Client{Session: Session{Ledger: book}, Direct: func(context.Context, agentwire.Message) (agentwire.Message, error) { return idle, nil },
				Installation: func(context.Context) (agentwire.Installation, bool) {
					return agentwire.Installation{ContainerID: strings.Repeat("a", 64), Version: "dev"}, tc.ready
				},
			}
			_ = c.connected(ctx, ch, &workerState{}, nil, nil, &nodeOperationWorker{}, new(connectionState))
			if len(ch.sent) != len(tc.want) {
				t.Fatalf("sent %+v", ch.sent)
			}
			for i, want := range tc.want {
				if ch.sent[i].Kind != want {
					t.Fatalf("message %d: %s, want %s", i, ch.sent[i].Kind, want)
				}
			}
		})
	}
}

func TestComposeOfferUsesPollElapsedTimeWhenAgentClockIsAhead(t *testing.T) {
	ctx := t.Context()
	book, err := ledger.Open(ctx, filepath.Join(t.TempDir(), "node.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = book.Close() })
	compiled, err := release.Compile(ctx, []byte("services: {web: {image: 'nginx@sha256:"+strings.Repeat("a", 64)+"'}}"), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := compiled.Bind(release.Binding{Target: "prod", ConfigVersion: "v1", HealthTimeout: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	// On the Agent's clock the control-plane deadline looks two minutes old.
	expires := time.Now().Add(-2 * time.Minute).UnixMilli()
	offer := agentwire.Offer{Execution: "exec", Target: "prod", Digest: snapshot.Digest(), ExpiresMS: expires,
		LeaseMS: 45000, Snapshot: []byte(snapshot.JSON())}
	msg, err := agentwire.Encode(agentwire.KindOffer, offer)
	if err != nil {
		t.Fatal(err)
	}
	ack, _ := agentwire.Encode(agentwire.KindReceiptAck, agentwire.Ack{ID: "exec"})
	ch := &scriptChannel{replies: []agentwire.Message{msg, ack}}
	c := Client{Session: Session{Ledger: book}}
	var nextSample time.Time
	if err := c.cycle(ctx, ch, &workerState{}, nil, &inventoryProgress{}, &nextSample, &nodeOperationWorker{}, true); err != nil {
		t.Fatal(err)
	}
	entry, err := book.Get(ctx, "exec")
	if err != nil || entry.Expires.UnixMilli() != expires {
		t.Fatalf("entry %+v, %v", entry, err)
	}

	// A replay keeps the original deadline and does not start the work again.
	admitted, err := c.Session.Accept(ctx, msg, time.Now().Add(-time.Minute))
	if err != nil || admitted.Start {
		t.Fatalf("replay %+v, %v", admitted, err)
	}
	offer.Execution = "late"
	msg, err = agentwire.Encode(agentwire.KindOffer, offer)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Session.Accept(ctx, msg, time.Now().Add(-time.Minute)); !errors.Is(err, ledger.ErrExpired) {
		t.Fatalf("expired poll was accepted: %v", err)
	}
}
