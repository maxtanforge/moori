// Package installation reports the Agent's verified Docker container identity.
package installation

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
	"github.com/maxtanforge/moori/internal/version"
)

// Read resolves the Agent's identity from a Docker-generated mount and confirms
// it with the managed engine. Native execution and a separate managed engine
// have no Agent container on that engine.
func Read(ctx context.Context, d *client.Client) (agentwire.Installation, bool) {
	var p agentwire.Installation
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return p, false
	}
	defer f.Close()
	id, err := fromMounts(f)
	if err != nil {
		return p, false
	}
	if id == "" {
		for _, marker := range []string{"/.dockerenv", "/run/.containerenv"} {
			if _, err := os.Stat(marker); !os.IsNotExist(err) {
				return p, false
			}
		}
		return outsideDocker(), true
	}
	if d == nil {
		return p, false
	}
	read, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	c, err := d.ContainerInspect(read, id)
	if errdefs.IsNotFound(err) {
		return outsideDocker(), true
	}
	if err != nil || c.ContainerJSONBase == nil || c.ID != id || c.State == nil || !c.State.Running || c.Config == nil {
		return p, false
	}
	mode := "docker"
	project := c.Config.Labels["com.docker.compose.project"]
	if project != "" || c.Config.Labels["com.docker.compose.service"] != "" {
		mode = "external-compose"
	}
	return agentwire.Installation{ContainerID: id, ContainerName: strings.TrimPrefix(c.Name, "/"), ComposeProject: project, Version: version.Version, InstallMode: mode}, true
}

func outsideDocker() agentwire.Installation {
	return agentwire.Installation{Version: version.Version, InstallMode: agentwire.InstallOutsideDocker}
}
