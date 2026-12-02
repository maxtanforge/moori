package nodeops

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	dockerimage "github.com/moby/docker-image-spec/specs-go/v1"
	ocispec "github.com/opencontainers/image-spec/specs-go/v1"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type releaseDocker struct {
	*replacingDocker
	source string
	labels map[string]string
}

func (d releaseDocker) ContainerInspect(ctx context.Context, key string) (container.InspectResponse, error) {
	if key == "web" {
		key = d.oldID
	}
	out, err := d.replacingDocker.ContainerInspect(ctx, key)
	if err == nil && key == d.oldID {
		out.Config.Image = d.source
		out.Config.Labels = d.labels
	}
	return out, err
}

func (d releaseDocker) ImageInspect(_ context.Context, ref string, _ ...client.ImageInspectOption) (image.InspectResponse, error) {
	if ref == d.source || slices.Contains(d.steps, "pull") {
		return image.InspectResponse{}, nil
	}
	return image.InspectResponse{}, errdefs.NotFound(errors.New("not pulled"))
}

func TestContainerReleaseAcceptsAnyCurrentImageAndChecksExplicitContainerID(t *testing.T) {
	const repo = "registry.example/team/spic-server"
	ref := repo + "@sha256:" + strings.Repeat("d", 64)
	for _, tc := range []struct {
		name, source, approvedID, protectedAgentID string
		compose, pullFails, startFails             bool
	}{
		{name: "success", source: repo + ":v1"},
		{name: "same digest", source: ref},
		{name: "Agent renamed after dispatch", source: ref, protectedAgentID: strings.Repeat("a", 64)},
		{name: "confirmed rename", source: "registry.example/team/spic-go-server:v1", approvedID: strings.Repeat("a", 64)},
		{name: "replaced since confirmation", source: "registry.example/team/spic-go-server:v1", approvedID: strings.Repeat("c", 64)},
		{name: "invalid approval", source: "registry.example/team/spic-go-server:v1", approvedID: "short"},
		{name: "confirmed compose", source: "registry.example/team/spic-go-server:v1", approvedID: strings.Repeat("a", 64), compose: true},
		{name: "different repository", source: "registry.example/team/other:v1"},
		{name: "different registry", source: "old.example/other/team:v1"},
		{name: "local image ID", source: "sha256:" + strings.Repeat("c", 64)},
		{name: "unparseable current reference", source: "<none>:<none>"},

		{name: "compose", source: repo + ":v1", compose: true},
		{name: "failed pull", source: repo + ":v1", pullFails: true},
		{name: "failed start restores original", source: repo + ":v1", startFails: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := releaseDocker{replacingDocker: &replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64),
				oldName: "web", running: true, failStart: tc.startFails}, source: tc.source}
			if tc.compose {
				d.labels = map[string]string{"com.docker.compose.project": "app"}
			}
			r := Runner{Docker: d, PullImage: func(_ context.Context, image string) error {
				d.steps = append(d.steps, "pull")
				if image != ref || tc.pullFails {
					return errors.New("pull failed")
				}
				return nil
			}}
			result, err := r.Run(t.Context(), nodeops.Request{Action: nodeops.ContainerRelease, Name: "web", Container: tc.approvedID, ProtectedAgentID: tc.protectedAgentID, Image: ref})
			switch tc.name {
			case "success", "confirmed rename", "different repository", "different registry", "local image ID", "unparseable current reference":
				if err != nil || result.Container.FullID != d.newID || d.createConfig.Image != ref ||
					!slices.Contains(d.createConfig.Env, "MODE=old") || len(d.createHost.Mounts) != 1 ||
					!slices.Equal(d.steps, []string{"pull", "create", "stop-old", "rename-old", "rename-new", "start-new", "remove-old"}) {
					t.Fatalf("replacement failed or lost original configuration, steps %v, error %v", d.steps, err)
				}
			case "same digest":
				if err != nil || result.Container.FullID != d.oldID || len(d.steps) != 0 {
					t.Fatalf("same digest was reapplied, steps %v, error %v", d.steps, err)
				}
			case "failed start restores original":
				if err == nil || !d.running || d.oldName != "web" || !slices.Contains(d.steps, "start-old") || slices.Contains(d.steps, "remove-old") {
					t.Fatalf("original was not restored, steps %v, error %v", d.steps, err)
				}
			case "failed pull":
				if err == nil || !slices.Equal(d.steps, []string{"pull"}) {
					t.Fatalf("failed pull touched the container, steps %v, error %v", d.steps, err)
				}
			default:
				if err == nil || len(d.steps) != 0 {
					t.Fatalf("disallowed target was touched, steps %v, error %v", d.steps, err)
				}
			}
		})
	}
}

func TestReleaseUsesVersionTagForThePinnedImage(t *testing.T) {
	const repo = "registry.example/team/web"
	digest := repo + "@sha256:" + strings.Repeat("d", 64)
	imageID := "sha256:" + strings.Repeat("e", 64)
	for _, tc := range []struct {
		name                        string
		tagID, stagedID             string
		running, wantStop, wantFail bool
	}{
		{"tag absent", "", imageID, true, true, false},
		{"tag present", imageID, imageID, true, true, false},
		{"stopped container", "", imageID, false, false, false},
		{"tag conflict", "sha256:" + strings.Repeat("f", 64), imageID, true, false, true},
		{"tag moved during create", imageID, "sha256:" + strings.Repeat("f", 64), true, false, true},
		{"tag moved for stopped container", imageID, "sha256:" + strings.Repeat("f", 64), false, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := &replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: tc.running}
			d := &versionReleaseDocker{
				releaseDocker: releaseDocker{replacingDocker: old, source: repo + ":old"},
				digest:        digest, tag: repo + ":0.1.1", imageID: imageID, tagID: tc.tagID, stagedID: tc.stagedID,
			}
			_, err := (Runner{Docker: d}).Run(t.Context(), nodeops.Request{Action: nodeops.ContainerRelease, Name: "web", Image: digest})
			if (err != nil) != tc.wantFail || slices.Contains(d.steps, "stop-old") != tc.wantStop {
				t.Fatalf("steps %v, error %v", d.steps, err)
			}
			if !tc.wantFail && (d.createConfig.Image != d.tag || d.tagID != imageID) {
				t.Fatalf("unexpected deployment %s, tag image %s", d.createConfig.Image, d.tagID)
			}
		})
	}
}

type versionReleaseDocker struct {
	releaseDocker
	digest, tag, imageID, tagID, stagedID string
}

func (d *versionReleaseDocker) ImageInspect(_ context.Context, ref string, _ ...client.ImageInspectOption) (image.InspectResponse, error) {
	switch ref {
	case d.digest:
		return image.InspectResponse{ID: d.imageID, Config: &dockerimage.DockerOCIImageConfig{ImageConfig: ocispec.ImageConfig{Labels: map[string]string{"org.opencontainers.image.version": "0.1.1"}}}}, nil
	case d.tag:
		if d.tagID != "" {
			return image.InspectResponse{ID: d.tagID}, nil
		}
	}
	return image.InspectResponse{}, errdefs.NotFound(errors.New("missing image"))
}

func (d *versionReleaseDocker) ImageTag(_ context.Context, id, ref string) error {
	if id != d.imageID || ref != d.tag || d.tagID != "" {
		return errors.New("unexpected tag")
	}
	d.tagID = id
	return nil
}

func (d *versionReleaseDocker) ContainerInspect(ctx context.Context, id string) (container.InspectResponse, error) {
	c, err := d.releaseDocker.ContainerInspect(ctx, id)
	if err == nil && id == d.newID {
		c.Image = d.stagedID
	}
	return c, err
}
