// Package selfupgrade identifies the running Agent and supervises local upgrades.
package selfupgrade

import (
	"context"
	"errors"
	"os"
	"path"
	"strconv"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/client"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/version"
)

var noIdentity = errors.New("cannot verify the running Agent container")

func identify(ctx context.Context, d *client.Client) (container.InspectResponse, agentwire.UpgradePoll, error) {
	var none container.InspectResponse
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return none, agentwire.UpgradePoll{}, noIdentity
	}
	id := fromMounts(f)
	f.Close()
	if id == "" {
		return none, agentwire.UpgradePoll{}, noIdentity
	}
	c, err := d.ContainerInspect(ctx, id)
	if err != nil || c.ContainerJSONBase == nil || c.ID != id || c.State == nil || !c.State.Running || c.State.Pid <= 0 || c.Config == nil {
		return none, agentwire.UpgradePoll{}, noIdentity
	}
	// Match the mount namespace of the actual daemon-reported init process.
	// PID namespaces can be shared, so matching a PID namespace alone is insufficient.
	ours, err := os.Stat("/proc/self/ns/mnt")
	if err != nil {
		return none, agentwire.UpgradePoll{}, noIdentity
	}
	theirs, err := os.Stat(path.Join("/host/proc", strconv.Itoa(c.State.Pid), "ns/mnt"))
	if err != nil || !os.SameFile(ours, theirs) {
		return none, agentwire.UpgradePoll{}, noIdentity
	}
	i, err := d.ImageInspect(ctx, c.Image)
	if err != nil || i.ID != c.Image {
		return none, agentwire.UpgradePoll{}, noIdentity
	}
	mode := "docker"
	if c.Config.Labels["com.docker.compose.project"] != "" || c.Config.Labels["com.docker.compose.service"] != "" {
		mode = "external-compose"
		if _, err := managed(c); err == nil {
			mode = "compose"
		}
	}
	workflowURL := agentwire.UpgradeWorkflowURL(mode, os.Getenv("MOORI_UPGRADE_WORKFLOW_URL"))
	return c, agentwire.UpgradePoll{WorkflowURL: workflowURL, ContainerID: id, ContainerName: strings.TrimPrefix(c.Name, "/"), ComposeProject: c.Config.Labels["com.docker.compose.project"], ImageDigest: imageDigest(c.Config.Image, i.RepoDigests), Version: version.Version, InstallMode: mode}, nil
}
