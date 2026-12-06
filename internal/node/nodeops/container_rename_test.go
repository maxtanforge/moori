package nodeops

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/errdefs"
	"github.com/opencontainers/image-spec/specs-go/v1"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type renameDocker struct {
	*replacingDocker
	desired          string
	busy             bool
	project          string
	stagedName       string
	staleAfterCreate bool
	wrongID          bool
	raceAfterRename  bool
	raceDuringStart  bool
}

func (d *renameDocker) ContainerCreate(ctx context.Context, cfg *container.Config, host *container.HostConfig, endpoints *network.NetworkingConfig, platform *v1.Platform, name string) (container.CreateResponse, error) {
	if d.busy && name == d.desired {
		return container.CreateResponse{}, errdefs.Conflict(errors.New("in use"))
	}
	d.stagedName = name
	if d.staleAfterCreate {
		d.oldName = "external"
	}
	return d.replacingDocker.ContainerCreate(ctx, cfg, host, endpoints, platform, name)
}

func (d *renameDocker) ContainerInspect(ctx context.Context, id string) (container.InspectResponse, error) {
	c, err := d.replacingDocker.ContainerInspect(ctx, id)
	if err == nil && id == d.oldID {
		if d.raceAfterRename && slices.Contains(d.steps, "rename-old") {
			c.Name = "/external"
		}
		if d.wrongID {
			c.ID = strings.Repeat("e", 64)
		}
		c.Config.Labels = map[string]string{"com.docker.compose.project": d.project}
	}
	if err == nil && id == d.newID {
		c.Name = "/" + d.stagedName
		if d.raceDuringStart && slices.Contains(d.steps, "start-new") {
			c.Name = "/external"
		}
	}
	return c, err
}

func (d *renameDocker) ContainerRename(ctx context.Context, id, name string) error {
	if d.busy && name == d.desired {
		return errdefs.Conflict(errors.New("in use"))
	}
	return d.replacingDocker.ContainerRename(ctx, id, name)
}

func TestRenameStandaloneContainer(t *testing.T) {
	always := "always"
	withRestart := &nodeops.ContainerEdit{Restart: &always}
	for _, tc := range []struct {
		test, expected, project                            string
		edit                                               *nodeops.ContainerEdit
		stopped, wrongID, raceAfterRename, raceDuringStart bool
		busy, failStart, staleAfterCreate                  bool
		steps                                              []string
		wantErr                                            bool
	}{
		{test: "in place", expected: "web", steps: []string{"rename-old"}},
		{test: "empty edit in place", expected: "web", edit: &nodeops.ContainerEdit{}, steps: []string{"rename-old"}},
		{test: "stopped combined", expected: "web", edit: withRestart, stopped: true, steps: []string{"create", "remove-old"}},
		{test: "external rename after rename", expected: "web", raceAfterRename: true, wantErr: true, steps: []string{"rename-old"}},
		{test: "candidate renamed before cleanup", expected: "web", edit: withRestart, raceDuringStart: true, wantErr: true, steps: []string{"create", "stop-old", "start-new", "remove-new", "start-old"}},
		{test: "different ID", expected: "web", wrongID: true, wantErr: true},
		{test: "stale name", expected: "old", wantErr: true},
		{test: "compose", expected: "web", project: "stack", wantErr: true},
		{test: "busy", expected: "web", busy: true, wantErr: true},
		{test: "busy combined", expected: "web", edit: withRestart, busy: true, wantErr: true},
		{test: "combined", expected: "web", edit: withRestart, steps: []string{"create", "stop-old", "start-new", "remove-old"}},
		{test: "restore", expected: "web", edit: withRestart, failStart: true, wantErr: true, steps: []string{"create", "stop-old", "start-new", "remove-new", "start-old"}},
		{test: "stale after staging", expected: "web", edit: withRestart, staleAfterCreate: true, wantErr: true, steps: []string{"create", "remove-new"}},
	} {
		t.Run(tc.test, func(t *testing.T) {
			d := &renameDocker{
				replacingDocker: &replacingDocker{
					oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web",
					running: !tc.stopped, failStart: tc.failStart,
				},
				desired: "renamed", busy: tc.busy, project: tc.project,
				staleAfterCreate: tc.staleAfterCreate, wrongID: tc.wrongID, raceAfterRename: tc.raceAfterRename, raceDuringStart: tc.raceDuringStart,
			}
			req := nodeops.Request{Action: nodeops.ContainerRename, Target: d.oldID, Name: d.desired, ExpectedName: tc.expected, Edit: tc.edit}
			result, err := (Runner{Docker: d}).Run(t.Context(), req)
			if (err != nil) != tc.wantErr || !slices.Equal(d.steps, tc.steps) {
				t.Fatalf("steps %v err %v", d.steps, err)
			}
			wantID := d.oldID
			if d.stagedName != "" {
				wantID = d.newID
			}
			if err == nil && (result.Container == nil || result.Container.FullID != wantID || result.Container.Name != d.desired) {
				t.Fatalf("result %+v", result.Container)
			}
			if tc.failStart && (d.oldName != "web" || !d.running) {
				t.Fatal("original not restored")
			}
		})
	}
}
