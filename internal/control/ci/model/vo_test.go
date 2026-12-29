package model

import (
	"encoding/json"
	"maps"
	"testing"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func TestDeploymentPublicFields(t *testing.T) {
	d := storage.ServiceDeployment{ID: "deploy", State: "waiting", Target: "prod", Release: "r1", Execution: "internal-log-key"}
	want := map[string]string{"id": "deploy", "state": "waiting", "target": "prod", "release": "r1"}
	check := func() {
		t.Helper()
		data, err := json.Marshal(NewDeploymentVO(d))
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]string
		if err = json.Unmarshal(data, &fields); err != nil || !maps.Equal(fields, want) {
			t.Fatalf("unexpected deployment response %s: %v", data, err)
		}
	}
	check()
	d.WaitingReason, d.Error, d.RollbackOf = "offline", "failed", "previous"
	want["waiting_reason"], want["error"], want["rollback_of"] = d.WaitingReason, d.Error, d.RollbackOf
	check()
}
