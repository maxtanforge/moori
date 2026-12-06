package nodeops

import (
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
	core "github.com/maxtanforge/moori/internal/core/nodeops"
)

// AgentReplacement preserves the inspected mount sources, network attachments,
// and container configuration while the upgrade supervisor controls restarts.
func AgentReplacement(c container.InspectResponse, ref string) (*container.Config, *container.HostConfig, *network.NetworkingConfig, error) {
	cfg, host, net, err := prepareReplacement(c, core.ContainerEdit{Image: ref})
	if err != nil {
		return nil, nil, nil, err
	}
	host.RestartPolicy = container.RestartPolicy{Name: "no"}
	return cfg, host, net, nil
}
