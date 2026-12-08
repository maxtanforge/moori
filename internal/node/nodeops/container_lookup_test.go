package nodeops

import (
	"context"
	"strings"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type containerLookupDocker struct {
	Docker
	inspect container.InspectResponse
	queried string
}

func (d *containerLookupDocker) ContainerInspect(_ context.Context, key string) (container.InspectResponse, error) {
	d.queried = key
	return d.inspect, nil
}

func TestLookupRequiresExactStandaloneName(t *testing.T) {
	const name = "web"
	id := strings.Repeat("a", 64)
	d := &containerLookupDocker{inspect: container.InspectResponse{
		ContainerJSONBase: &container.ContainerJSONBase{ID: id, Name: "/" + name},
		Config:            &container.Config{},
	}}
	r := Runner{Docker: d}
	req := nodeops.Request{Action: nodeops.ContainerLookup, Target: name}
	result, err := r.Run(t.Context(), req)
	if err != nil || result.Container == nil || result.Container.FullID != id || result.ResourceObservedAt == "" || d.queried != name {
		t.Fatalf("lookup result: %+v, query: %q, error: %v", result, d.queried, err)
	}
	d.inspect.Config.Labels = map[string]string{composeProjectLabel: "project"}
	if _, err := r.Run(t.Context(), req); err == nil {
		t.Fatal("accepted Compose container")
	}
	d.inspect.Config.Labels = nil
	d.inspect.Name = "/different"
	if _, err := r.Run(t.Context(), req); err == nil {
		t.Fatal("accepted a non-exact name")
	}
}
