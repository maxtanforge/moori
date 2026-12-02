package selfupgrade

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/distribution/reference"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

// A release changes these gates only after the Docker/Compose interruption
// matrix for that installation mode passes on a real daemon.

type Node struct {
	docker *client.Client
	db     string
}

func New(d *client.Client, db string) *Node { return &Node{d, db} }
func (n *Node) Capabilities(ctx context.Context) []string {
	c, p, err := identify(ctx, n.docker)
	if err != nil {
		return nil
	}
	caps := []string{nodecaps.AgentIdentity}
	if dockerAccepted && p.InstallMode == "docker" && n.eligible(ctx, c, p) {
		caps = append(caps, nodecaps.AgentUpgradeDocker)
	}
	if composeAccepted && p.InstallMode == "compose" && n.eligible(ctx, c, p) {
		caps = append(caps, nodecaps.AgentUpgradeCompose)
	}
	return caps
}
func volume(c container.InspectResponse, dest string) string {
	for _, m := range c.Mounts {
		if m.Destination == dest && m.Type == mount.TypeVolume && m.RW && m.Driver == "local" {
			return m.Name
		}
	}
	return ""
}
func (n *Node) eligible(ctx context.Context, c container.InspectResponse, p agentwire.UpgradePoll) bool {
	db, err := filepath.Abs(n.db)
	if err != nil || db != "/data/agent.db" || c.HostConfig == nil || c.HostConfig.AutoRemove || c.HostConfig.Privileged || c.Config.User != "" || c.Config.Labels["com.docker.swarm.service.id"] != "" || len(c.Config.Cmd) != 0 || len(c.HostConfig.VolumesFrom) != 0 || len(c.Config.Entrypoint) != 1 || c.Config.Entrypoint[0] != "moori-agent" || p.ImageDigest == "" {
		return false
	}
	a, b := volume(c, dataDir), volume(c, journalDir)
	if a == "" || b == "" || a == b {
		return false
	}
	for _, m := range c.HostConfig.Mounts {
		if (m.Target == dataDir || m.Target == journalDir) && m.VolumeOptions != nil && m.VolumeOptions.Subpath != "" {
			return false
		}
	}
	for _, m := range c.Mounts {
		if strings.HasPrefix(m.Destination, dataDir+"/") || strings.HasPrefix(m.Destination, journalDir+"/") {
			return false
		}
		if m.Destination == dataDir || m.Destination == journalDir {
			v, err := n.docker.VolumeInspect(ctx, m.Name)
			if err != nil || v.Driver != "local" || len(v.Options) != 0 || v.Mountpoint != m.Source {
				return false
			}
		}
	}
	for _, m := range c.Mounts {
		if m.RW && m.Destination != dataDir && m.Destination != journalDir && !(p.InstallMode == "compose" && m.Source == projectDir && m.Destination == projectDir) && !(m.Type == mount.TypeBind && m.Source == "/var/run/docker.sock" && m.Destination == m.Source) {
			return false
		}
	}
	for _, e := range c.Config.Env {
		if strings.HasPrefix(e, "MOORI_DATA_DIR=") && e != "MOORI_DATA_DIR=/data" {
			return false
		}
	}
	return true
}
func (n *Node) Evidence(ctx context.Context) (agentwire.UpgradePoll, bool) {
	c, p, err := identify(ctx, n.docker)
	if err != nil {
		return agentwire.UpgradePoll{}, false
	}
	if volume(c, journalDir) != "" {
		r, err := journal(journalDir, nil)
		if err == nil && !r.Ack && r.Phase == "preparing" && r.Command.SourceContainerID == p.ContainerID && (dockerAccepted || composeAccepted) {
			_ = n.launch(ctx, r)
		}
		known := p.ContainerID == r.Command.SourceContainerID || p.ContainerID == r.CandidateID || p.ContainerID == r.RestoredID
		if r.Phase == "manual" && volume(c, dataDir) == r.DataVolume && volume(c, journalDir) == r.JournalVolume && (p.ImageDigest == r.Command.SourceImage && p.Version == r.SourceVersion || p.ImageDigest == r.Command.TargetImage && p.Version == r.Command.TargetVersion) {
			known = true
		}
		if err == nil && r.Ack && known && (dockerAccepted || composeAccepted) {
			_ = n.cleanup(ctx, r)
		}
		if err == nil && !r.Ack && known {
			p.UpgradeID = r.Command.UpgradeID
			p.Phase = r.Phase
			p.Decision = r.Decision
			p.CandidateID = r.CandidateID
			p.Reason = r.Reason
		}
	}
	return p, true
}
func fingerprint(c container.InspectResponse) (string, error) {
	if c.HostConfig == nil {
		return "", errDrift
	}
	h := *c.HostConfig
	h.RestartPolicy = container.RestartPolicy{}
	mounts := slices.Clone(c.Mounts)
	slices.SortFunc(mounts, func(a, b container.MountPoint) int { return strings.Compare(a.Destination, b.Destination) })
	b, err := json.Marshal([]any{c.Config, h, mounts})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}
func sameRepository(a, b string) bool {
	x, e := reference.ParseNormalizedNamed(a)
	if e != nil {
		return false
	}
	y, e := reference.ParseNormalizedNamed(b)
	if e != nil {
		return false
	}
	return x.Name() == y.Name() && imageDigest(a, []string{a}) == a && imageDigest(b, []string{b}) == b
}
func (n *Node) Command(ctx context.Context, cmd agentwire.UpgradeCommand) error {
	if !dockerAccepted && !composeAccepted {
		return nil
	}
	c, p, e := identify(ctx, n.docker)
	if e != nil {
		return e
	}
	if cmd.Action != "start" {
		if volume(c, journalDir) == "" {
			return errDrift
		}
		r, e := journal(journalDir, func(r *record) error {
			if cmd.Action == "resolved" && (volume(c, dataDir) != r.DataVolume || volume(c, journalDir) != r.JournalVolume) {
				return errDrift
			}
			return applyReply(r, cmd, p, time.Now())
		})
		if e == nil && r.Ack {
			return n.cleanup(ctx, r)
		}
		return e
	}
	allowed := dockerAccepted && p.InstallMode == "docker" || composeAccepted && p.InstallMode == "compose"
	if !allowed || !n.eligible(ctx, c, p) || !taskID.MatchString(cmd.UpgradeID) || p.ContainerID != cmd.SourceContainerID || p.ImageDigest != cmd.SourceImage || cmd.SourceImage == cmd.TargetImage || !sameRepository(cmd.SourceImage, cmd.TargetImage) || cmd.TargetVersion == "" || cmd.DeadlineMS <= time.Now().UnixMilli() {
		return errDrift
	}
	var projectInfo *project
	if p.InstallMode == "compose" {
		projectInfo, e = managed(c)
		if e != nil {
			return e
		}

	}
	hash, e := fingerprint(c)
	if e != nil {
		return e
	}
	r, e := journal(journalDir, func(r *record) error {
		if r.Command.UpgradeID != "" {
			if r.Command == cmd {
				return nil
			}
			return errDrift
		}
		var dataPath string
		for _, m := range c.Mounts {
			if m.Destination == dataDir {
				dataPath = m.Source
			}
		}
		*r = record{SourceVersion: p.Version, Project: projectInfo, DataPath: dataPath, Command: cmd, Phase: "preparing", Step: "pull", SourceID: c.Image, Name: strings.TrimPrefix(c.Name, "/"), Restart: c.HostConfig.RestartPolicy, ConfigHash: hash, DataVolume: volume(c, dataDir), JournalVolume: volume(c, journalDir)}
		return nil
	})
	if e != nil {
		return e
	}
	return n.launch(ctx, r)
}

const helperLabel = "io.moori.agent.upgrade.helper"

func (n *Node) launch(ctx context.Context, r record) error {
	name := "moori-upgrade-" + r.Command.UpgradeID
	h, err := n.docker.ContainerInspect(ctx, name)
	if errdefs.IsNotFound(err) {
		cfg := &container.Config{Image: r.Command.SourceImage, Entrypoint: []string{"/usr/local/bin/moori-agent"}, Cmd: []string{"supervise-upgrade"}, Labels: map[string]string{helperLabel: r.Command.UpgradeID}}
		host := &container.HostConfig{NetworkMode: "none", RestartPolicy: container.RestartPolicy{Name: container.RestartPolicyUnlessStopped}, Mounts: []mount.Mount{{Type: mount.TypeVolume, Source: r.DataVolume, Target: dataDir}, {Type: mount.TypeVolume, Source: r.JournalVolume, Target: journalDir}, {Type: mount.TypeBind, Source: "/var/run/docker.sock", Target: "/var/run/docker.sock"}}}
		if r.Project != nil {
			host.Mounts = append(host.Mounts, mount.Mount{Type: mount.TypeBind, Source: projectDir, Target: projectDir})
		}
		created, e := n.docker.ContainerCreate(ctx, cfg, host, nil, nil, name)
		if e != nil {
			return errors.New("无法创建升级容器")
		}
		h, err = n.docker.ContainerInspect(ctx, created.ID)
	}
	if err != nil || h.Config == nil || h.HostConfig == nil || h.HostConfig.Privileged || !slices.Equal([]string(h.Config.Entrypoint), []string{"/usr/local/bin/moori-agent"}) || !slices.Equal([]string(h.Config.Cmd), []string{"supervise-upgrade"}) || h.HostConfig.RestartPolicy.Name != container.RestartPolicyUnlessStopped || h.State == nil || h.Config.Labels[helperLabel] != r.Command.UpgradeID || h.Image != r.SourceID || volume(h, dataDir) != r.DataVolume || volume(h, journalDir) != r.JournalVolume {
		return errDrift
	}
	if _, err = journal(journalDir, func(s *record) error {
		if s.Command != r.Command || s.HelperID != "" && s.HelperID != h.ID {
			return errDrift
		}
		s.HelperID = h.ID
		return nil
	}); err != nil {
		return err
	}
	if !h.State.Running {
		return n.docker.ContainerStart(ctx, h.ID, container.StartOptions{})
	}
	return nil
}
func (n *Node) cleanup(ctx context.Context, r record) error {
	if r.HelperID != "" {
		h, e := n.docker.ContainerInspect(ctx, r.HelperID)
		if e == nil {
			if h.Config == nil || h.Config.Labels[helperLabel] != r.Command.UpgradeID || h.Image != r.SourceID {
				return errDrift
			}
			if e = n.docker.ContainerRemove(ctx, r.HelperID, container.RemoveOptions{Force: true}); e != nil {
				return e
			}
		} else if !errdefs.IsNotFound(e) {
			return e
		}
	}
	if r.Phase == "committed" {
		if e := n.docker.ContainerRemove(ctx, r.Command.SourceContainerID, container.RemoveOptions{}); e != nil && !errdefs.IsNotFound(e) {
			return e
		}
	}
	if e := os.Remove(filepath.Join(journalDir, "snapshot.tar")); e != nil && !errors.Is(e, os.ErrNotExist) {
		return e
	}
	return os.Remove(filepath.Join(journalDir, "active.json"))
}
