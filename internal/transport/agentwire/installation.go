package agentwire

import (
	"strings"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

// These wire names preserve installation reporting for older Agents. The
// controller only acknowledges identity and cannot issue a replacement command.
const KindInstallation = "agent.upgrade.poll"
const KindInstallationAck = "agent.upgrade.command"
const InstallOutsideDocker = "outside-docker"

type Installation struct {
	ContainerName  string `json:"container_name,omitempty"`
	ComposeProject string `json:"compose_project,omitempty"`
	ContainerID    string `json:"container_id"`
	Version        string `json:"version"`
	InstallMode    string `json:"install_mode"`
}

// Protects checks a Docker operation against the Agent's verified installation.
// Container releases also get an ID fence for the final Docker lookup by name.
func (p Installation) Protects(r *nodeops.Request) bool {
	if p.ContainerID == "" || !r.Action.Mutates() {
		return false
	}
	switch {
	case r.Action.ComposeFileOperation() || r.Action == nodeops.ComposeRemove:
		if p.ComposeProject != "" {
			return p.ComposeProject == r.Target
		}
		return p.InstallMode == "compose" || p.InstallMode == "external-compose"
	case r.Action == nodeops.NetworkConnect || r.Action == nodeops.NetworkDisconnect:
		return r.Container == p.ContainerID
	case strings.HasPrefix(string(r.Action), "container."):
		if r.Action == nodeops.ContainerRelease {
			r.ProtectedAgentID = p.ContainerID
			if r.Container == "" && p.ContainerName == "" {
				return true
			}
		}
		return r.Target == p.ContainerID || r.Container == p.ContainerID || r.Name != "" && r.Name == p.ContainerName
	default:
		return false
	}
}
