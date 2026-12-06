package selfupgrade

import (
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func TestDecisionIsExclusive(t *testing.T) {
	for _, tc := range []struct {
		now  int64
		want string
	}{{99, "commit"}, {100, "rollback"}} {
		r := record{Ready: true, Command: agentwire.UpgradeCommand{DeadlineMS: 100}}
		choose(&r, time.UnixMilli(tc.now), true)
		choose(&r, time.UnixMilli(200), false)
		if r.Decision != tc.want {
			t.Fatal(r.Decision)
		}
	}
}
func TestJournalRejectsStaleSessionConfirmation(t *testing.T) {
	d := t.TempDir()
	_, err := journal(d, func(r *record) error {
		r.Command = agentwire.UpgradeCommand{UpgradeID: "a", DeadlineMS: 100, TargetImage: "digest", TargetVersion: "v2"}
		r.CandidateID = "new"
		r.Phase = "verifying"
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = journal(d, func(r *record) error {
		return applyReply(r, agentwire.UpgradeCommand{Action: "ready", UpgradeID: "a", CandidateID: "other", TargetImage: "digest"}, agentwire.UpgradePoll{ContainerID: "new", ImageDigest: "digest", Version: "v2"}, time.UnixMilli(1))
	})
	if err == nil {
		t.Fatal("accepted foreign candidate")
	}
	got, err := journal(d, nil)
	if err != nil || got.Ready {
		t.Fatal(got, err)
	}
}
