package nodeops

import (
	"strings"
	"testing"
)

func TestCIDeclaredCreate(t *testing.T) {
	image := "reg.example/team/app@sha256:" + strings.Repeat("b", 64)
	paths := []string{"/var/run/docker.sock:/socket"}
	for _, edit := range []*ContainerEdit{{Image: "untrusted:latest"}, {PullScope: &RegistryScope{RegistryID: "elsewhere"}}, {Binds: &paths}} {
		if _, err := CIDeclaredCreate("web", image, "", edit); err == nil {
			t.Fatal("accepted caller override")
		}
	}
	req, err := CIDeclaredCreate("web", image, "reg-id", &ContainerEdit{})
	if err != nil || !req.CIDeclaration || req.Edit.Image != image || req.Edit.PullScope.RegistryID != "reg-id" {
		t.Fatal(req, err)
	}
}

func TestContainerReleaseConfigIsBoundToRelease(t *testing.T) {
	value := "value"
	cfg := &ContainerReleaseConfig{Environment: map[string]*string{"MODE": &value}}
	req := Request{Action: ContainerRelease, Name: "web", Image: "reg.example/team/app@sha256:" + strings.Repeat("b", 64), ReleaseConfig: cfg}
	if err := req.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := (Request{Action: ContainerStart, Target: strings.Repeat("a", 64), ReleaseConfig: cfg}).Validate(); err == nil {
		t.Fatal("accepted a config payload on a non-release action")
	}
	cfg.Labels = map[string]*string{"com.docker.compose.project": &value}
	if err := req.Validate(); err == nil {
		t.Fatal("accepted a Docker-owned label")
	}
}

func TestReleaseConfigApplyKeepsOriginalDeclarationMaps(t *testing.T) {
	original := "original"
	initial := ContainerEdit{Environment: map[string]*string{"MODE": &original, "KEEP": &original}}
	applied := initial
	patch := &ContainerReleaseConfig{Environment: map[string]*string{"MODE": nil}}
	patch.Apply(&applied)
	if len(applied.Environment) != 2 || applied.Environment["MODE"] != nil || applied.Environment["KEEP"] != &original ||
		initial.Environment["MODE"] != &original {
		t.Fatalf("configuration merge changed the original declaration: %v", applied.Environment)
	}
	if fields := patch.Fields(); len(fields) != 1 {
		t.Fatalf("missing fingerprint field: %+v", fields)
	} else if _, ok := fields["environment.MODE"]; !ok {
		t.Fatalf("missing explicit null field: %+v", fields)
	}
}
