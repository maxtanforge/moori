package session

import (
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"testing"
)

func TestInstallationIgnoresLegacyUpgradeInstruction(t *testing.T) {
	reply, err := agentwire.Encode(agentwire.KindInstallationAck, map[string]string{"action": "start", "upgrade_id": "retired"})
	if err != nil {
		t.Fatal(err)
	}
	ch := &scriptChannel{replies: []agentwire.Message{reply}}
	if err := reportInstallation(ch, agentwire.Installation{Version: "dev"}); err != nil {
		t.Fatal(err)
	}
	if len(ch.sent) != 1 || ch.sent[0].Kind != agentwire.KindInstallation {
		t.Fatal(ch.sent)
	}
}

func TestIdentityStartsWithNormalHeartbeat(t *testing.T) {
	for _, kind := range []string{agentwire.KindIdle, agentwire.KindRecovery} {
		var body any = struct{}{}
		if kind == agentwire.KindRecovery {
			body = agentwire.Recovery{Epoch: "recover"}
		}
		m, e := agentwire.Encode(kind, body)
		if e != nil {
			t.Fatal(e)
		}
		ch := &scriptChannel{replies: []agentwire.Message{m}}
		if e = (Client{}).identityHeartbeat(t.Context(), ch, &workerState{}); e != nil {
			t.Fatal(e)
		}
		if len(ch.sent) != 1 || ch.sent[0].Kind != agentwire.KindHeartbeat {
			t.Fatal(ch.sent)
		}
	}
}
