package nodeops

import (
	"github.com/docker/docker/api/types/container"
	"strings"
	"testing"
)

func TestDeclaredRuntimeChecksOnlyManagedFields(t *testing.T) {
	old := container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{HostConfig: &container.HostConfig{}}, Config: &container.Config{Env: []string{"PASSWORD=secret", "DISCOVERED=old"}}}
	fields := map[string]string{"environment.PASSWORD": ""}
	stamps, err := runtimeFingerprints(old, fields, "target123")
	if err != nil {
		t.Fatal(err)
	}
	old.Config.Env[1] = "DISCOVERED=changed"
	if err = checkRuntimeFingerprints(old, stamps, "target123"); err != nil {
		t.Fatal(err)
	}
	old.Config.Env[0] = "PASSWORD=changed-secret"
	err = checkRuntimeFingerprints(old, stamps, "target123")
	if err == nil || !strings.Contains(err.Error(), "environment.PASSWORD") || strings.Contains(err.Error(), "secret") {
		t.Fatal(err)
	}
}
