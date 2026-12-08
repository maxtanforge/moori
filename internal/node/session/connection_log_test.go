package session

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

func TestConnectionLogReportsTransitionsOnly(t *testing.T) {
	var out bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&out, nil))
	var last connectionState
	for _, state := range []connectionState{unavailable, unavailable, online, online, unavailable, incompatibleProtocol, incompatibleProtocol, online} {
		last.report(log, state)
	}
	if got := strings.Count(out.String(), "\n"); got != 5 {
		t.Fatalf("got %d transitions: %s", got, &out)
	}
	if !strings.Contains(out.String(), "incompatible_protocol") {
		t.Fatal(&out)
	}
}
