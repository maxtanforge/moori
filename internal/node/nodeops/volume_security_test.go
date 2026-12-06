package nodeops

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/volume"
	"github.com/docker/docker/errdefs"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type scopedVolumeDocker struct {
	*createDocker
	volumes map[string]volume.Volume
}

func (d scopedVolumeDocker) VolumeInspect(_ context.Context, name string) (volume.Volume, error) {
	if v, ok := d.volumes[name]; ok {
		return v, nil
	}
	return volume.Volume{}, errdefs.NotFound(errors.New("missing volume"))
}
func (d scopedVolumeDocker) VolumeCreate(_ context.Context, opts volume.CreateOptions) (volume.Volume, error) {
	v := volume.Volume{Name: opts.Name, Scope: "local", Driver: opts.Driver, Labels: opts.Labels}
	d.volumes[v.Name] = v
	return v, nil
}

func TestCIPrivateVolumeNamesIsolateEnvironments(t *testing.T) {
	d := scopedVolumeDocker{&createDocker{createErr: errdefs.Conflict(errors.New("stop after checking staged mounts"))}, map[string]volume.Volume{}}
	names := map[string]bool{}
	for _, owner := range []string{strings.Repeat("a", 32), strings.Repeat("b", 32)} {
		specs := []string{"data:/app/data"}
		req, err := nodeops.CIDeclaredCreate("web", "reg.example/app@sha256:"+strings.Repeat("d", 64), "", &nodeops.ContainerEdit{Volumes: &specs})
		if err != nil {
			t.Fatal(err)
		}
		req.CIVolumeOwner = owner
		req.CIVolumeGrants = map[string]string{"data": "rw"}
		d.host = nil
		_, _ = (Runner{Docker: d}).Run(t.Context(), req)
		if d.host == nil || len(d.host.Mounts) != 1 {
			t.Fatal("did not stage private volume")
		}
		name := d.host.Mounts[0].Source
		if name == "data" || names[name] {
			t.Fatal("global or shared physical volume name", name)
		}
		names[name] = true
	}
}
func TestCIGrantChecksAccessAndActualVolume(t *testing.T) {
	for _, tc := range []struct {
		spec, mode, driver        string
		missing, options, allowed bool
	}{
		{"shared:/data:ro", "", "local", false, false, false},
		{"shared:/data:ro", "ro", "local", false, false, true},
		{"shared:/data", "rw", "local", false, false, true},
		{"shared:/data", "ro", "local", false, false, false},
		{"shared:/data:ro", "ro", "local", true, false, false},
		{"shared:/data:ro", "ro", "local", false, true, false},
		{"shared:/data:ro", "ro", "plugin", false, false, false},
	} {
		d := scopedVolumeDocker{&createDocker{createErr: errdefs.Conflict(errors.New("stop after stage"))}, map[string]volume.Volume{}}
		row := volume.Volume{Name: "shared", Driver: tc.driver, Scope: "local"}
		if tc.options {
			row.Options = map[string]string{"type": "none"}
		}
		if !tc.missing {
			d.volumes["shared"] = row
		}
		var edit nodeops.ContainerEdit
		if err := json.Unmarshal([]byte(`{"external_volumes":["`+tc.spec+`"]}`), &edit); err != nil {
			t.Fatal(err)
		}
		req, err := nodeops.CIDeclaredCreate("web", "reg.example/app@sha256:"+strings.Repeat("d", 64), "", &edit)
		if err != nil {
			t.Fatal(err)
		}
		req.CIVolumeOwner = strings.Repeat("a", 32)
		if tc.mode != "" {
			if err := json.Unmarshal([]byte(`{"ci_volume_grants":{"shared":"`+tc.mode+`"}}`), &req); err != nil {
				t.Fatal(err)
			}
		}
		_, err = (Runner{Docker: d}).Run(t.Context(), req)
		if tc.allowed && tc.mode == "ro" && d.host != nil {
			opts := d.host.Mounts[0].VolumeOptions
			if opts == nil || !opts.NoCopy {
				t.Fatal("Docker could populate a read-only granted volume from image contents")
			}
		}
		if (d.host != nil) != tc.allowed || tc.allowed && d.host.Mounts[0].Source != "shared" || tc.missing && len(d.volumes) != 0 {
			t.Fatalf("grant case %+v staged=%v err=%v", tc, d.host != nil, err)
		}
	}
}

type unsafeMountDocker struct {
	*replacingDocker
	bind, missing, options bool
}

func (d unsafeMountDocker) ContainerInspect(ctx context.Context, id string) (container.InspectResponse, error) {
	old, err := d.replacingDocker.ContainerInspect(ctx, id)
	if id == d.oldID && d.bind {
		old.Mounts = append(old.Mounts, container.MountPoint{Type: mount.TypeBind, Source: "/srv/data", Destination: "/host"})
	}
	return old, err
}
func (d unsafeMountDocker) VolumeInspect(ctx context.Context, name string) (volume.Volume, error) {
	if d.missing {
		return volume.Volume{}, errdefs.NotFound(errors.New("gone"))
	}
	v := volume.Volume{Name: name, Driver: "local", Scope: "local"}
	if d.options {
		v.Options = map[string]string{"device": "/host"}
	}
	return v, nil
}
func TestUnsafeInheritedMountKeepsOriginal(t *testing.T) {
	for _, tc := range []struct{ bind, missing, options bool }{{true, false, false}, {false, true, false}, {false, false, true}} {
		d := unsafeMountDocker{&replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: true}, tc.bind, tc.missing, tc.options}
		_, err := (Runner{Docker: d}).Run(t.Context(), nodeops.Request{Action: nodeops.ContainerReplace, Target: d.oldID, Edit: &nodeops.ContainerEdit{}})
		if err == nil || len(d.steps) != 0 || !d.running {
			t.Fatalf("unsafe preflight: case %+v steps %v err %v", tc, d.steps, err)
		}
	}
}

func testMountPoints(host *container.HostConfig) []container.MountPoint {
	if host == nil {
		return nil
	}
	var points []container.MountPoint
	for _, m := range host.Mounts {
		points = append(points, container.MountPoint{Type: m.Type, Name: m.Source, Destination: m.Target, RW: !m.ReadOnly})
	}
	return points
}

func TestPrivateVolumeReusesDataFromLegacyAgent(t *testing.T) {
	owner := strings.Repeat("a", 32)
	d := scopedVolumeDocker{&createDocker{}, map[string]volume.Volume{"data": {Name: "data", Scope: "local", Driver: "local", Labels: map[string]string{ciVolumeOwnerLabel: owner}}}}
	mounts := []mount.Mount{{Source: "data"}}
	if err := (Runner{Docker: d}).resolveCIPrivateVolumes(t.Context(), nodeops.Request{CIVolumeOwner: owner}, mounts); err != nil || mounts[0].Source != "data" || len(d.volumes) != 1 {
		t.Fatal("legacy data was not reused", mounts, err)
	}
}
func TestReleaseChecksGrantForExistingMountEvenOnSameDigest(t *testing.T) {
	ref := "reg.example/app@sha256:" + strings.Repeat("c", 64)
	for _, tc := range []struct {
		owner, grant string
		ok           bool
	}{
		{"", "", false}, {strings.Repeat("1", 32), "", false}, {strings.Repeat("1", 32), "ro", false}, {strings.Repeat("1", 32), "rw", true},
	} {
		d := releaseDocker{replacingDocker: &replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: true}, source: ref}
		req := nodeops.Request{Action: nodeops.ContainerRelease, Name: "web", Image: ref, CIVolumeOwner: tc.owner}
		if tc.grant != "" {
			req.CIVolumeGrants = map[string]string{"app-data": tc.grant}
		}
		_, err := (Runner{Docker: d}).Run(t.Context(), req)
		if (err == nil) != tc.ok || len(d.steps) != 0 {
			t.Fatal("no-op grant check", tc, err, d.steps)
		}
	}
}

type switchedVolumeDocker struct{ *replacingDocker }

func (d switchedVolumeDocker) VolumeInspect(_ context.Context, name string) (volume.Volume, error) {
	v := volume.Volume{Name: name, Driver: "local", Scope: "local", CreatedAt: "initial"}
	if len(d.steps) != 0 {
		v.CreatedAt = "replacement"
	}
	return v, nil
}
func TestChangedVolumeDiscardsStageBeforeOldContainerStops(t *testing.T) {
	d := switchedVolumeDocker{&replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: true}}
	_, err := (Runner{Docker: d}).Run(t.Context(), nodeops.Request{Action: nodeops.ContainerReplace, Target: d.oldID, Edit: &nodeops.ContainerEdit{}})
	if err == nil || strings.Join(d.steps, ",") != "create,remove-new" || !d.running {
		t.Fatal("changed volume switched original", err, d.steps)
	}
}

func TestReplaceRejectsInheritedVolumeDriverBeforeStaging(t *testing.T) {
	d := &replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: true}
	old, err := d.ContainerInspect(t.Context(), d.oldID)
	if err != nil {
		t.Fatal(err)
	}
	old.HostConfig.VolumeDriver = "external-driver"
	if _, _, _, err := prepareReplacement(old, nodeops.ContainerEdit{}); err == nil {
		t.Fatal("replacement would carry an inherited volume plugin into staging")
	}
}

type inheritedHostDocker struct {
	releaseDocker
	host container.HostConfig
}

func (d inheritedHostDocker) ContainerInspect(ctx context.Context, id string) (container.InspectResponse, error) {
	c, err := d.releaseDocker.ContainerInspect(ctx, id)
	if err == nil && c.ID == d.oldID {
		c.HostConfig = &d.host
	}
	return c, err
}

func TestInheritedStoragePrivilegesRejectedOnReleaseAndReplacement(t *testing.T) {
	digest := "registry.example/app@sha256:" + strings.Repeat("d", 64)
	for _, tc := range []struct {
		name string
		host container.HostConfig
	}{
		{"privileged", container.HostConfig{Privileged: true}},
		{"sys-admin", container.HostConfig{CapAdd: []string{"SYS_ADMIN"}}},
		{"prefixed capability", container.HostConfig{CapAdd: []string{"cap_sys_admin"}}},
		{"all capabilities", container.HostConfig{CapAdd: []string{"all"}}},
		{"device mapping", container.HostConfig{Resources: container.Resources{Devices: []container.DeviceMapping{{}}}}},
		{"device rule", container.HostConfig{Resources: container.Resources{DeviceCgroupRules: []string{"c 1:3 r"}}}},
		{"device request", container.HostConfig{Resources: container.Resources{DeviceRequests: []container.DeviceRequest{{}}}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := inheritedHostDocker{releaseDocker{replacingDocker: &replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: true}, source: digest}, tc.host}
			for _, req := range []nodeops.Request{
				{Action: nodeops.ContainerReplace, Target: d.oldID, Edit: &nodeops.ContainerEdit{}},
				{Action: nodeops.ContainerRelease, Name: "web", Image: digest, CIVolumeOwner: strings.Repeat("e", 32)},
			} {
				if _, err := (Runner{Docker: d}).Run(t.Context(), req); err == nil || len(d.steps) != 0 || !d.running {
					t.Fatalf("%s changed original or accepted storage privileges: steps=%v err=%v", req.Action, d.steps, err)
				}
			}
			for _, action := range []nodeops.Action{nodeops.ContainerStop, nodeops.ContainerStart} {
				if _, err := (Runner{Docker: d}).Run(t.Context(), nodeops.Request{Action: action, Target: d.oldID}); err != nil {
					t.Fatalf("lifecycle action %s: %v", action, err)
				}
			}
		})
	}
}
func TestReplacementPreservesOrdinaryNetworkSettings(t *testing.T) {
	d := &replacingDocker{oldID: strings.Repeat("a", 64), newID: strings.Repeat("b", 64), oldName: "web", running: true}
	old, err := d.ContainerInspect(t.Context(), d.oldID)
	if err != nil {
		t.Fatal(err)
	}
	old.HostConfig.NetworkMode = "bridge"
	old.HostConfig.CapAdd = []string{"NET_BIND_SERVICE"}
	_, host, _, err := prepareReplacement(old, nodeops.ContainerEdit{})
	if err != nil || host.NetworkMode != "bridge" || len(host.CapAdd) != 1 || host.CapAdd[0] != "NET_BIND_SERVICE" {
		t.Fatal("network settings changed", err)
	}
}
