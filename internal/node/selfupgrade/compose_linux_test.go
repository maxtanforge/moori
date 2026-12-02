package selfupgrade

import (
	"encoding/json"
	"testing"
)

func TestVersionOverrideIsLimitedToOneServiceImage(t *testing.T) {
	p := project{Service: "agent"}
	var v map[string]map[string]map[string]string
	if err := json.Unmarshal(p.version("example@digest"), &v); err != nil {
		t.Fatal(err)
	}
	if len(v) != 1 || len(v["services"]) != 1 || len(v["services"]["agent"]) != 1 || v["services"]["agent"]["image"] != "example@digest" {
		t.Fatal(v)
	}
}
