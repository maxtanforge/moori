package session

import (
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"testing"
)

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
		if e = (Client{}).upgradeHeartbeat(t.Context(), ch, &workerState{}); e != nil {
			t.Fatal(e)
		}
		if len(ch.sent) != 1 || ch.sent[0].Kind != agentwire.KindHeartbeat {
			t.Fatal(ch.sent)
		}
	}
}
