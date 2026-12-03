package composefiles

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagedGenerationPreservesSourcesAcrossRecreation(t *testing.T) {
	root := filepath.Join(t.TempDir(), "managed")
	content := "# keep this comment\nservices:\n  app:\n    image: nginx\n"
	s, snap, err := CreateManaged(root, "app", content, func(s *Sources, snap Snapshot) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	opened, err := OpenManaged(root, "app", s.root)
	if err != nil {
		t.Fatal(err)
	}
	read, err := opened.Read()
	if err != nil || read.Revision != snap.Revision || read.Files[0] != (File{"compose.yaml", content}) {
		t.Fatalf("read %#v %v", read, err)
	}
	second, _, err := CreateManaged(root, "app", content+"# new generation\n", func(*Sources, Snapshot) error { return nil })
	if err != nil || second.root == s.root {
		t.Fatalf("recreate %v", err)
	}
	if _, err := OpenManaged(root, "unrelated", s.root); !errors.Is(err, ErrSourceUnavailable) {
		t.Fatalf("unrelated: %v", err)
	}
	if _, err := OpenManaged(root, "app", filepath.Dir(root)); !errors.Is(err, ErrSourceUnavailable) {
		t.Fatalf("external: %v", err)
	}
}

func TestManagedValidationFailureDiscardsSource(t *testing.T) {
	root := filepath.Join(t.TempDir(), "managed")
	expected := errors.New("docker config failed")
	_, _, err := CreateManaged(root, "app", "services: {}", func(*Sources, Snapshot) error { return expected })
	if !errors.Is(err, expected) {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 0 {
		t.Fatalf("residue %v %v", entries, err)
	}
}

func TestManagedModelRejectsRelativeBindPaths(t *testing.T) {
	for _, tc := range []struct {
		typ, src string
		valid    bool
	}{
		{"bind", "./data", false}, {"bind", "~/data", false}, {"bind", "data", false}, {"bind", "/srv/data", false}, {"volume", "data", true},
	} {
		data := fmt.Sprintf(`{"volumes":{"data":{"name":"app_data"}},"services":{"app":{"volumes":[{"type":%q,"source":%q}]}}}`, tc.typ, tc.src)
		model, err := validateProjectModel([]byte(data), "app", nil)
		if (err == nil) != tc.valid || tc.valid && len(model.Services) != 1 {
			t.Fatalf("%s: %v %v", tc.src, model, err)
		}
	}
}

func TestWholeProjectVolumeAuthorization(t *testing.T) {
	const base = `{"services":{"a":{},"z":%s},"volumes":{"v":%s}}`
	const external = `{"external":true,"name":"db"}`
	for _, tc := range []struct {
		service, volume, grant string
		allow                  bool
	}{
		{`{"volumes":[{"type":"volume","source":"v","read_only":true}]}`, external, "ro", true},
		{`{"volumes":[{"type":"volume","source":"v"}]}`, external, "ro", false},
		{`{"volumes":[{"type":"volume","source":"v"}]}`, external, "rw", true},
		{`{"volumes":[{"type":"volume","source":"v","read_only":true}]}`, external, "", false},
		{`{}`, `{"name":"other_data"}`, "rw", false},
		{`{}`, `{"name":"app_v","driver_opts":{"type":"none","o":"bind","device":"/"}}`, "rw", false},
		{`{"volumes_from":["other"]}`, `{}`, "", false},
		{`{"volumes":[{"type":"bind","source":"/private"}]}`, `{}`, "", false},
		{`{"volumes":[{"type":"volume"}]}`, `{}`, "", false},
		{`{"use_api_socket":true}`, `{}`, "", false},
		{`{"privileged":true}`, `{}`, "", false},
		{`{"post_start":[{"command":"true","privileged":true}]}`, `{}`, "", false},
		{`{"pre_stop":[{"command":"true","privileged":true}]}`, `{}`, "", false},
		{`{"cap_add":["CAP_SYS_ADMIN"]}`, `{}`, "", false},
		{`{"cap_add":["ALL"]}`, `{}`, "", false},
		{`{"devices":[{"source":"/dev/sda","target":"/dev/sda"}]}`, `{}`, "", false},
		{`{"device_cgroup_rules":["a *:* rwm"]}`, `{}`, "", false},
		{`{"deploy":{"resources":{"reservations":{"devices":[{"capabilities":["gpu"]}]}}}}`, `{}`, "", false},
		{`{"gpus":"all"}`, `{}`, "", false},
		{`{"cap_add":["NET_BIND_SERVICE"]}`, `{}`, "", true},
	} {
		_, err := validateProjectModel([]byte(fmt.Sprintf(base, tc.service, tc.volume)), "app", map[string]string{"db": tc.grant})
		if (err == nil) != tc.allow {
			t.Errorf("volume %#v: %v", tc, err)
		}
	}
}

func TestReadOnlyExternalOverlayRetainsSubpathAndDisablesCopy(t *testing.T) {
	model, err := validateProjectModel([]byte(`{"services":{"app":{"volumes":[{"type":"volume","source":"data","target":"/db","read_only":true,"volume":{"subpath":"backup"}}]}},"volumes":{"data":{"name":"db","external":true}}}`), "app", map[string]string{"db": "ro"})
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(model.readOnlyOverrides)
	if err != nil || !strings.Contains(string(data), `"nocopy":true`) || !strings.Contains(string(data), `"subpath":"backup"`) {
		t.Fatalf("unsafe mount overlay: %s %v", data, err)
	}
}
