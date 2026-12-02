package nodeops

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type deleteImageDocker struct {
	Docker
	rows               []container.Summary
	listErr, removeErr error
	removed            string
	inspectID          string
	tags               []string
	tagMoved           bool
}

func (d *deleteImageDocker) ContainerList(_ context.Context, options container.ListOptions) ([]container.Summary, error) {
	if !options.All {
		panic("must include stopped containers")
	}
	return d.rows, d.listErr
}

func (d *deleteImageDocker) ImageInspect(_ context.Context, ref string, _ ...client.ImageInspectOption) (image.InspectResponse, error) {
	id := d.inspectID
	if d.tagMoved && ref != d.inspectID {
		return image.InspectResponse{ID: "sha256:" + strings.Repeat("b", 64)}, nil
	}
	return image.InspectResponse{ID: id, RepoTags: d.tags}, nil
}

func (d *deleteImageDocker) ImageRemove(_ context.Context, id string, options image.RemoveOptions) ([]image.DeleteResponse, error) {
	if options.Force || options.PruneChildren {
		panic("unsafe removal options")
	}
	d.removed = id
	if id == "docker.io/library/demo:old" {
		d.tags = []string{"demo:keep"}
	}
	return nil, d.removeErr
}

func TestDeleteImageChecksLiveUsage(t *testing.T) {
	id := "sha256:" + strings.Repeat("a", 64)
	for _, tc := range []struct {
		name               string
		rows               []container.Summary
		listErr, removeErr error
		tags               []string
		called, success    bool
	}{
		{name: "unused", called: true, success: true},
		{name: "unrelated container", rows: []container.Summary{{ImageID: "sha256:" + strings.Repeat("b", 64)}}, called: true, success: true},
		{name: "running", rows: []container.Summary{{ImageID: id, State: "running"}}},
		{name: "stopped", rows: []container.Summary{{ImageID: id, State: "exited"}}},
		{name: "multiple tags", tags: []string{"demo:old", "demo:keep"}},
		{name: "unknown usage", listErr: errors.New("offline")},
		{name: "concurrent container creation", called: true, removeErr: errdefs.Conflict(errors.New("in use"))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := &deleteImageDocker{rows: tc.rows, listErr: tc.listErr, removeErr: tc.removeErr, inspectID: id, tags: tc.tags}
			result, err := (Runner{Docker: d}).Run(context.Background(), nodeops.Request{Action: nodeops.ImageDelete, ImageID: id})
			if (err == nil) != tc.success || (d.removed != "") != tc.called {
				t.Fatalf("removed=%q result=%+v err=%v", d.removed, result, err)
			}
			if tc.success && result.ImageID != id {
				t.Fatal(result)
			}
		})
	}
}

func TestUntagImageRetainsTheImageAndChecksTheLiveReference(t *testing.T) {
	id := "sha256:" + strings.Repeat("a", 64)
	for _, test := range []struct {
		name               string
		tags               []string
		moved, wantSuccess bool
	}{
		{"remove one tag", []string{"demo:old", "demo:keep"}, false, true},
		{"keep the final tag", []string{"demo:old"}, false, false},
		{"tag moved to another image", []string{"demo:old", "demo:keep"}, true, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			d := &deleteImageDocker{inspectID: id, tags: test.tags, tagMoved: test.moved, listErr: errors.New("no container scan during untag")}
			result, err := (Runner{Docker: d}).Run(t.Context(), nodeops.Request{Action: "image.untag", ImageID: id, Image: "demo:old"})
			if !test.wantSuccess {
				if err == nil || d.removed != "" {
					t.Fatalf("removed=%q error=%v", d.removed, err)
				}
				return
			}
			if err != nil || d.removed != "docker.io/library/demo:old" || result.ImageID != id || result.ImageRemovedAt != "" || result.ResourceObservedAt == "" || result.ImageReferences == nil || strings.Join(result.ImageReferences.Tags, ",") != "demo:keep" {
				t.Fatalf("removed=%q result=%+v error=%v", d.removed, result, err)
			}
		})
	}
}
