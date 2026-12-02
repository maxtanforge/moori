package nodeops

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestContainerRenameProtocol(t *testing.T) {
	id := strings.Repeat("a", 64)
	for _, tc := range []struct {
		action                 Action
		target, original, name string
		valid                  bool
	}{
		{ContainerRename, id, "before", "after", true},
		{ContainerRename, id, "before", "before", false},
		{ContainerRename, id, "", "after", false},
		{ContainerRename, id, "before", "", false},
		{ContainerRename, id, "before", "bad/name", false},
		{ContainerRename, id, "before", "a", false},
		{ContainerRename, id[:12], "before", "after", false},
		{ContainerInspect, id, "before", "", false},
	} {
		req := Request{Action: tc.action, Target: tc.target, ExpectedName: tc.original, Name: tc.name}
		if err := req.Validate(); (err == nil) != tc.valid {
			t.Errorf("validate %+v: %v", req, err)
		}
	}
	req := Request{Action: ContainerRename, Target: id, ExpectedName: "before", Name: "after"}
	req.Edit = &ContainerEdit{Image: "app:v2", PullScope: &RegistryScope{RegistryID: "private"}}
	scope, image, ok := req.RegistryAccess()
	if err := req.Validate(); err != nil || !ok || scope.RegistryID != "private" || image != "app:v2" {
		t.Fatalf("registry scope %+v %s %v, validation %v", scope, image, ok, err)
	}
	var edit ContainerEdit
	if err := json.Unmarshal([]byte(`{"ports":[]}`), &edit); err != nil || edit.Empty() {
		t.Fatal("explicit port clearing must recreate")
	}
}

func TestContainerRenameLocalDirect(t *testing.T) {
	var ports []string
	for _, tc := range []struct {
		edit   *ContainerEdit
		direct bool
	}{
		{nil, true}, {&ContainerEdit{}, true}, {&ContainerEdit{Ports: &ports}, false},
	} {
		req := Request{Action: ContainerRename, Edit: tc.edit}
		if req.LocalDirect() != tc.direct {
			t.Errorf("edit %+v: want local direct %t", tc.edit, tc.direct)
		}
	}
}
