package nodeops

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/volume"
	"github.com/docker/docker/errdefs"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

const ciVolumeOwnerLabel = "io.moori.ci.target"

type volumePolicy struct {
	scoped    bool
	owner     string
	grants    map[string]string
	createdAt map[string]string
}

func volumePolicyFor(req nodeops.Request) volumePolicy {
	return volumePolicy{scoped: req.CIDeclaration || req.Action == nodeops.ContainerRelease, owner: req.CIVolumeOwner, grants: req.CIVolumeGrants, createdAt: map[string]string{}}
}

// Look up a previously created private volume before allocating one. Older
// agents used the unqualified logical name and the same target instance label.
func (r Runner) resolveCIPrivateVolumes(ctx context.Context, req nodeops.Request, mounts []mount.Mount) error {
	for i, m := range mounts {
		if req.CIVolumeOwner == "" {
			return errors.New("missing deployment environment for private volume")
		}
		physical := fmt.Sprintf("moori-ci-%x", sha256.Sum256([]byte(req.CIVolumeOwner+"\x00"+m.Source)))
		row, err := r.Docker.VolumeInspect(ctx, physical)
		if errdefs.IsNotFound(err) {
			legacy, legacyErr := r.Docker.VolumeInspect(ctx, m.Source)
			switch {
			case legacyErr == nil && legacy.Labels[ciVolumeOwnerLabel] == req.CIVolumeOwner:
				physical = m.Source
				row, err = legacy, nil
			case legacyErr != nil && !errdefs.IsNotFound(legacyErr):
				return dockerError(legacyErr)
			default:
				row, err = r.Docker.VolumeCreate(ctx, volume.CreateOptions{Name: physical, Driver: "local", Labels: map[string]string{ciVolumeOwnerLabel: req.CIVolumeOwner}})
			}
		}
		if err != nil {
			return dockerError(err)
		}
		if !plainLocalVolume(row, physical) || row.Labels[ciVolumeOwnerLabel] != req.CIVolumeOwner {
			return errors.New("private volume does not belong to this deployment environment or has unsupported driver options")
		}
		mounts[i].Source = physical
	}
	return nil
}

func plainLocalVolume(v volume.Volume, name string) bool {
	return v.Name == name && v.Driver == "local" && v.Scope == "local" && len(v.Options) == 0
}

type volumeReference struct {
	name     string
	readOnly bool
}

// Docker also represents named volumes in the legacy HostConfig.Binds list.
func hostVolumeRefs(host *container.HostConfig) (map[string]volumeReference, error) {
	refs := map[string]volumeReference{}
	for _, spec := range host.Binds {
		parts := strings.Split(spec, ":")
		if len(parts) < 2 || len(parts) > 3 || !nodeops.ValidVolumeName(parts[0]) {
			return nil, errors.New("host path mounts cannot be deployed")
		}
		var ro bool
		if len(parts) == 3 {
			for _, flag := range strings.Split(parts[2], ",") {
				switch flag {
				case "ro":
					ro = true
				case "rw", "nocopy":
				default:
					return nil, errors.New("unsupported volume mount mode")
				}
			}
		}
		refs[parts[1]] = volumeReference{parts[0], ro}
	}
	for _, m := range host.Mounts {
		switch m.Type {
		case mount.TypeTmpfs:
			continue
		case mount.TypeVolume:
			if !nodeops.ValidVolumeName(m.Source) || m.VolumeOptions != nil && m.VolumeOptions.DriverConfig != nil {
				return nil, errors.New("deployment requires a named volume without mount driver configuration")
			}
			refs[m.Target] = volumeReference{m.Source, m.ReadOnly}
		default:
			return nil, errors.New("only named volumes and tmpfs mounts can be deployed")
		}
	}
	return refs, nil
}

func checkStoragePrivileges(host *container.HostConfig) error {
	if host.Privileged {
		return errors.New("existing container uses privileged mode")
	}
	if len(host.Devices) > 0 || len(host.DeviceCgroupRules) > 0 || len(host.DeviceRequests) > 0 {
		return errors.New("existing container requests host device access")
	}
	for _, capability := range host.CapAdd {
		switch strings.TrimPrefix(strings.ToUpper(capability), "CAP_") {
		case "SYS_ADMIN", "ALL":
			return errors.New("existing container has system mount privileges")
		}
	}
	return nil
}

func checkMountKinds(c container.InspectResponse) error {
	for _, m := range c.Mounts {
		if m.Type != mount.TypeVolume && m.Type != mount.TypeTmpfs {
			return errors.New("existing host path or unsupported mount prevents deployment")
		}
	}
	return nil
}

func (r Runner) checkVolume(ctx context.Context, ref volumeReference, p volumePolicy) error {
	row, err := r.Docker.VolumeInspect(ctx, ref.name)
	if err != nil || !plainLocalVolume(row, ref.name) {
		return errors.New("a selected volume is missing or is not a plain local Docker volume")
	}
	if timestamp, known := p.createdAt[ref.name]; known && timestamp != row.CreatedAt {
		return errors.New("a selected volume changed during deployment")
	}
	p.createdAt[ref.name] = row.CreatedAt
	if !p.scoped {
		return nil
	}
	if mode, granted := p.grants[ref.name]; granted {
		if mode == "rw" || mode == "ro" && ref.readOnly {
			return nil
		}
		return errors.New("volume write access is not granted to this deployment environment")
	}
	if p.owner == "" || row.Labels[ciVolumeOwnerLabel] != p.owner {
		return errors.New("volume access is not granted to this deployment environment")
	}
	return nil
}

func (r Runner) prepareHostVolumes(ctx context.Context, host *container.HostConfig, p volumePolicy) error {
	refs, err := hostVolumeRefs(host)
	if err != nil {
		return err
	}
	for _, ref := range refs {
		if err := r.checkVolume(ctx, ref, p); err != nil {
			return err
		}
	}
	// Docker can copy image contents into an empty volume during creation,
	// even on a read-only mount. Disable that write for read-only mounts.
	for i, m := range host.Mounts {
		if m.Type != mount.TypeVolume || !m.ReadOnly {
			continue
		}
		var opts mount.VolumeOptions
		if m.VolumeOptions != nil {
			opts = *m.VolumeOptions
		}
		opts.NoCopy = true
		host.Mounts[i].VolumeOptions = &opts
	}
	for i, bind := range host.Binds {
		parts := strings.Split(bind, ":")
		if len(parts) == 3 && refs[parts[1]].readOnly && !slices.Contains(strings.Split(parts[2], ","), "nocopy") {
			host.Binds[i] = bind + ",nocopy"
		}
	}
	return nil
}

// Docker has now pinned these references. Check effective mounts, including
// image defaults, before starting the staged container or stopping its predecessor.
func (r Runner) checkStagedVolumes(ctx context.Context, c container.InspectResponse, host *container.HostConfig, p volumePolicy) error {
	if err := checkMountKinds(c); err != nil {
		return err
	}
	refs, err := hostVolumeRefs(host)
	if err != nil {
		return err
	}
	for _, m := range c.Mounts {
		if m.Type != mount.TypeVolume {
			continue
		}
		ref := volumeReference{m.Name, !m.RW}
		if want, ok := refs[m.Destination]; ok {
			if ref != want {
				return errors.New("Docker changed a requested volume mount")
			}
			delete(refs, m.Destination)
		}
		if err := r.checkVolume(ctx, ref, p); err != nil {
			return err
		}
	}
	if len(refs) != 0 {
		return errors.New("Docker did not report all requested volume mounts")
	}
	return nil
}
