package nodeops

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/errdefs"

	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/registry"
)

func (r Runner) releaseContainer(ctx context.Context, req nodeops.Request) (nodeops.Result, error) {
	pullCtx, cancel := context.WithTimeout(ctx, req.Action.Timeout()-nodeops.ContainerReplace.Timeout())
	defer cancel()
	old, err := r.Docker.ContainerInspect(pullCtx, req.Name)
	if err != nil {
		return nodeops.Result{}, dockerError(err)
	}
	if old.ContainerJSONBase == nil || old.Name != "/"+req.Name || old.Config == nil {
		return nodeops.Result{}, errors.New("无法核实部署目标的容器名称")
	}
	if req.ProtectedAgentID != "" && req.ProtectedAgentID == old.ID {
		return nodeops.Result{}, errors.New("This container runs the node Agent. Use the original deployment on its host to update it.")
	}
	// Older queued releases may pin the original container ID explicitly.
	if req.Container != "" && old.ID != req.Container {
		return nodeops.Result{}, fmt.Errorf("容器 %q 已重新创建，请在部署环境中重新核对当前容器", req.Name)
	}
	if err := checkRuntimeFingerprints(old, req.CIRuntime, req.CIVolumeOwner); err != nil {
		return nodeops.Result{}, err
	}
	desired, _ := nodeops.ContainerReleaseImage(req.Image) // validated by Run
	replacement := nodeops.Request{Action: nodeops.ContainerReplace, Target: old.ID, Edit: &nodeops.ContainerEdit{Image: req.Image}}
	req.ReleaseConfig.Apply(replacement.Edit)
	if err := replacement.Validate(); err != nil {
		return nodeops.Result{}, err
	}
	_, host, _, err := prepareReplacement(old, *replacement.Edit)
	if err != nil {
		return nodeops.Result{}, err
	}
	if err := r.checkStagedVolumes(ctx, old, host, volumePolicyFor(req)); err != nil {
		return nodeops.Result{}, err
	}
	pinned, inspectErr := r.Docker.ImageInspect(pullCtx, req.Image)
	if inspectErr != nil {
		if !errdefs.IsNotFound(inspectErr) {
			return nodeops.Result{}, dockerError(inspectErr)
		}
		if r.PullImage == nil || r.PullImage(pullCtx, req.Image) != nil {
			return nodeops.Result{}, errors.New("could not pull the container release image through its registry")
		}
		pinned, err = r.Docker.ImageInspect(pullCtx, req.Image)
		if err != nil {
			return nodeops.Result{}, dockerError(err)
		}
	}
	runtimeRef, err := r.releaseRuntimeReference(pullCtx, desired, pinned)
	if err != nil {
		return nodeops.Result{}, err
	}
	var configuration *releaseConfiguration
	if !req.ReleaseConfig.Empty() {
		configuration = &releaseConfiguration{patch: req.ReleaseConfig}
		if pinned.Config != nil {
			configuration.imageLabels = pinned.Config.Labels
		}
	}
	if old.Config.Image == runtimeRef && (runtimeRef == req.Image || old.Image == pinned.ID) &&
		(configuration == nil || configuration.matches(old.Config)) {
		if req.CIDeclaration {
			if err := r.verifyReplacement(ctx, old.ID, hasReplacementHealthCheck(old.Config.Healthcheck)); err != nil {
				return nodeops.Result{}, err
			}
		}
		result := nodeops.Result{Container: &nodeops.Container{FullID: old.ID, Name: req.Name, Image: runtimeRef}}
		if configuration != nil && req.CIDeclaration {
			result.CIRuntime, err = runtimeFingerprints(old, configuration.patch.Fields(), req.CIVolumeOwner)
		}
		return result, err
	}
	replacement.Edit.Image = runtimeRef
	var expectedImageID string
	if runtimeRef != req.Image {
		expectedImageID = pinned.ID
	}
	cancel()
	replacement.CIRuntime = req.CIRuntime
	replacement.CIVolumeOwner = req.CIVolumeOwner
	replacement.CIVolumeGrants = req.CIVolumeGrants
	return r.replaceContainer(ctx, replacement, &old, expectedImageID, configuration)
}

// releaseConfiguration describes effective Docker values for the patched
// keys. A removed label falls back to the image default when one exists.
type releaseConfiguration struct {
	patch       *nodeops.ContainerReleaseConfig
	imageLabels map[string]string
}

func (c *releaseConfiguration) matches(config *container.Config) bool {
	env := make(map[string]string, len(config.Env))
	for _, pair := range config.Env {
		key, value, set := strings.Cut(pair, "=")
		if set {
			env[key] = value
		} else {
			delete(env, key)
		}
	}
	for key, want := range c.patch.Environment {
		value, set := env[key]
		if want == nil {
			if set {
				return false
			}
		} else if !set || value != *want {
			return false
		}
	}
	for key, want := range c.patch.Labels {
		label, set := config.Labels[key]
		if want == nil {
			defaultLabel, hasDefault := c.imageLabels[key]
			if set != hasDefault || label != defaultLabel {
				return false
			}
		} else if !set || label != *want {
			return false
		}
	}
	return true
}

// Only release versions form a local tag. Other OCI version strings are descriptive metadata.
var releaseVersionTag = regexp.MustCompile(`^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9][A-Za-z0-9.-]*)?$`)

func (r Runner) releaseRuntimeReference(ctx context.Context, desired registry.Image, pinned image.InspectResponse) (string, error) {
	if pinned.Config == nil {
		return desired.Reference, nil
	}
	version := pinned.Config.Labels["org.opencontainers.image.version"]
	if len(version) > 128 || !releaseVersionTag.MatchString(version) {
		return desired.Reference, nil
	}
	if !nodeops.ValidImageID(pinned.ID) {
		return "", errors.New("Docker did not return the pinned image ID")
	}
	tag := desired.Host + "/" + desired.Repository + ":" + version
	existing, err := r.Docker.ImageInspect(ctx, tag)
	switch {
	case errdefs.IsNotFound(err):
		if err := r.Docker.ImageTag(ctx, pinned.ID, tag); err != nil {
			return "", dockerMutationError(err)
		}
	case err != nil:
		return "", dockerError(err)
	case existing.ID != pinned.ID:
		return "", fmt.Errorf("release tag %s already refers to a different local image", tag)
	}
	return tag, nil
}
