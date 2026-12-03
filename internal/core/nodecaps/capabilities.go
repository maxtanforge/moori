// Package nodecaps defines the versioned capabilities used by remote nodes.
package nodecaps

import (
	"errors"
	"regexp"
	"slices"
	"strings"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

const (
	NamedVolumes        = "deployment.named-volumes/1"
	CIDeclaration       = "container.declare/1"
	ReleaseConfig       = "container.release-config/1"
	AgentIdentity       = "agent.identity/1"
	AgentUpgradeDocker  = "agent.upgrade.docker/1"
	AgentUpgradeCompose = "agent.upgrade.compose/1"
	Control             = "control/1"
	Deployment          = "deployment.compose/1"
	Secrets             = "deployment.secrets/1"
	Terminal            = "stream.terminal/1"
	Logs                = "stream.logs/1"
	RepositoryMigration = "container.release-migration/1"
)

var ErrIncompatible = errors.New("Agent protocol capability is unavailable")
var token = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,63}/[1-9][0-9]{0,3}$`)

func Operation(action nodeops.Action) string { return string(action) + "/1" }

func Supported() []string {
	caps := []string{Control, Deployment, Secrets, Terminal, Logs, NamedVolumes, RepositoryMigration, CIDeclaration, ReleaseConfig}
	for _, action := range []nodeops.Action{
		nodeops.ContainerInspect,
		nodeops.ContainerEditConfig,
		nodeops.ContainerCreate,
		nodeops.ContainerLogs,
		nodeops.ContainerStart,
		nodeops.ContainerStop,
		nodeops.ContainerRestart,
		nodeops.ContainerPause,
		nodeops.ContainerResume,
		nodeops.ContainerRemove,
		nodeops.ContainerResourcesUpdate,
		nodeops.ContainerRename,
		nodeops.ContainerReplace,
		nodeops.ContainerRelease,
		nodeops.ComposeRemove,
		nodeops.VolumeInspect,
		nodeops.VolumeCreate,
		nodeops.VolumeDelete,
		nodeops.NetworkInspect,
		nodeops.NetworkCreate,
		nodeops.NetworkConnect,
		nodeops.NetworkDisconnect,
		nodeops.NetworkDelete,
		nodeops.RegistryVerify,
		nodeops.RegistryPull,
		nodeops.ImageTagPreview,
		nodeops.ImageTag,
		nodeops.ImageUntag,
		nodeops.ImageDelete,
		nodeops.ImagePush,
		nodeops.ImageExport,
		nodeops.ImageImport,
		nodeops.ComposeSourceCreate,
		nodeops.ComposeSourceRead,
		nodeops.ComposeSourcePreview,
		nodeops.ComposeSourceSave,
		nodeops.ComposeSourceDeploy,
	} {
		caps = append(caps, Operation(action))
	}
	slices.Sort(caps)
	return caps
}

// Negotiate selects locally implemented versions and skips unknown optional capabilities.
func Negotiate(offer string) ([]string, error) {
	if len(offer) > 8192 || strings.Count(offer, ",") >= 128 {
		return nil, ErrIncompatible
	}
	supported := append(Supported(), AgentIdentity, AgentUpgradeDocker, AgentUpgradeCompose)
	var selected []string
	for _, entry := range strings.Split(offer, ",") {
		id := strings.TrimSpace(entry)
		if !token.MatchString(id) {
			return nil, ErrIncompatible
		}
		if slices.Contains(supported, id) {
			selected = append(selected, id)
		}
	}
	if !slices.Contains(selected, Control) {
		return nil, ErrIncompatible
	}
	slices.Sort(selected)
	return slices.Compact(selected), nil
}
