package selfupgrade

import (
	"strings"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

func TestManualResolutionRequiresFreshMatchingEvidence(t *testing.T) {
	id := strings.Repeat("a", 64)
	cmd := agentwire.UpgradeCommand{UpgradeID: "a", CandidateID: id, Action: "resolved"}
	base := agentwire.UpgradePoll{ContainerID: id, ImageDigest: "source", Version: "old"}
	for _, tc := range []struct {
		phase, id, img, version string
		ok                      bool
	}{
		{"manual", id, "source", "old", true}, {"manual", id, "target", "new", true}, {"manual", id, "target", "old", false}, {"manual", id, "other", "new", false}, {"manual", strings.Repeat("b", 64), "source", "old", false}, {"verifying", id, "source", "old", false},
	} {
		r := record{Command: agentwire.UpgradeCommand{UpgradeID: "a", SourceImage: "source", TargetImage: "target", TargetVersion: "new"}, Phase: tc.phase, SourceVersion: "old"}
		proof := base
		proof.ContainerID = tc.id
		proof.ImageDigest = tc.img
		proof.Version = tc.version
		err := applyReply(&r, cmd, proof, time.Now())
		if (err == nil) != tc.ok || r.Ack != tc.ok {
			t.Fatalf("case %+v: ack=%v err=%v", tc, r.Ack, err)
		}
	}
}
