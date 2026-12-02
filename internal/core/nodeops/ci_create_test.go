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
