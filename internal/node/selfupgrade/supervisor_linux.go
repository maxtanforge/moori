package selfupgrade

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	"github.com/maxtanforge/moori/internal/node/localinv"
	ops "github.com/maxtanforge/moori/internal/node/nodeops"
)

const candidateLabel = "io.moori.agent.upgrade.candidate"

func Supervise(ctx context.Context) error {
	// An unaccepted release must not permit a manually started supervisor to bypass the gate.
	if !dockerAccepted && !composeAccepted {
		return errors.New("当前版本尚未完成升级程序实机验收")
	}
	f, e := os.OpenFile(filepath.Join(journalDir, "helper.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	if e = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return e
	}
	d, closeDocker, e := localinv.DialClient()
	if e != nil {
		return e
	}
	defer closeDocker()
	mf, e := os.Open("/proc/self/mountinfo")
	if e != nil {
		return e
	}
	id := fromMounts(mf)
	mf.Close()
	for ctx.Err() == nil {
		r, e := journal(journalDir, nil)
		if e != nil {
			return e
		}
		if id == "" || id != r.HelperID {
			return errDrift
		}
		if r.Ack {
			return nil
		}
		if r.Phase == "manual" || r.Phase == "failed" || r.Phase == "committed" || r.Phase == "rolled_back" {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Second):
				continue
			}
		}
		acceptanceFault("before", r.Step)
		if e = step(ctx, d, r); e != nil {
			ping, stop := context.WithTimeout(ctx, 3*time.Second)
			_, pingErr := d.Ping(ping)
			stop()
			if pingErr != nil {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(time.Second):
					continue
				}
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			_, e = journal(journalDir, func(s *record) error {
				if s.Step != r.Step || s.Command != r.Command {
					return errDrift
				}
				s.Reason = "升级步骤失败：" + s.Step
				switch {
				case errors.Is(e, errDrift), s.Decision != "":
					s.Phase = "manual"
				case s.Phase == "preparing":
					s.Phase = "failed"
				default:
					s.Decision = "rollback"
					s.Phase = "rolling_back"
					s.Step = "stop-candidate"
					if s.Project != nil && strings.HasPrefix(r.Step, "compose-") {
						s.Step = "compose-stop-candidate"
					}
				}
				return nil
			})
			if e != nil {
				return e
			}
		}
	}
	return ctx.Err()
}
func restart(ctx context.Context, d *client.Client, id string, p container.RestartPolicy) error {
	_, e := d.ContainerUpdate(ctx, id, container.UpdateConfig{RestartPolicy: p})
	return e
}
func step(ctx context.Context, d *client.Client, r record) error {
	if r.Project != nil && strings.HasPrefix(r.Step, "compose-") {
		return composeStep(ctx, d, r)
	}
	src, e := d.ContainerInspect(ctx, r.Command.SourceContainerID)
	if e != nil {
		return errDrift
	}
	h, e := fingerprint(src)
	if e != nil || h != r.ConfigHash || src.Image != r.SourceID || src.State == nil || src.HostConfig == nil {
		return errDrift
	}
	disabled := container.RestartPolicy{Name: "no"}
	if src.HostConfig.RestartPolicy != disabled && src.HostConfig.RestartPolicy != r.Restart {
		return errDrift
	}
	oldName := "moori-previous-" + r.Command.UpgradeID
	if src.Name != "/"+r.Name && src.Name != "/"+oldName {
		return errDrift
	}
	next := func(step, phase string, more func(*record)) error {
		acceptanceFault("after", r.Step)
		_, err := journal(journalDir, func(s *record) error {
			if s.Command != r.Command || s.Step != r.Step {
				return errDrift
			}
			if s.Phase == "preparing" && (s.Cancel || time.Now().UnixMilli() >= s.Command.DeadlineMS) {
				s.Phase = "failed"
				s.Reason = "切换前已取消或超时"
				return nil
			}
			s.Step = step
			s.Phase = phase
			if more != nil {
				more(s)
			}
			return nil
		})
		return err
	}
	if e = checkWriters(ctx, d, src, r); e != nil {
		return e
	}
	stageName := "moori-candidate-" + r.Command.UpgradeID
	candidate := func() (container.InspectResponse, error) {
		id := r.CandidateID
		if id == "" {
			id = stageName
		}
		c, e := d.ContainerInspect(ctx, id)
		if e != nil {
			return c, e
		}
		if c.ContainerJSONBase == nil || c.Config == nil || c.State == nil || c.Config.Labels[candidateLabel] != r.Command.UpgradeID || c.Image != r.TargetID || volume(c, dataDir) != r.DataVolume || volume(c, journalDir) != r.JournalVolume {
			return c, errDrift
		}
		return c, nil
	}
	switch r.Step {
	case "pull":
		if !sameRepository(r.Command.SourceImage, r.Command.TargetImage) || (r.Project == nil && !dockerAccepted || r.Project != nil && !composeAccepted) {
			return errDrift
		}
		if r.Project == nil {
			if _, _, _, e = ops.AgentReplacement(src, r.Command.TargetImage); e != nil {
				return e
			}
		}
		if r.Project != nil {
			if e = r.Project.preflight(ctx, src, r.Command.SourceImage, r.Command.TargetImage); e != nil {
				return e
			}
		}
		if e = space(dataDir, journalDir); e != nil {
			return e
		}
		deadline, stop := context.WithDeadline(ctx, time.UnixMilli(r.Command.DeadlineMS))
		defer stop()
		if e = exec.CommandContext(deadline, "/usr/local/bin/docker", "--host", "unix:///var/run/docker.sock", "pull", r.Command.TargetImage).Run(); e != nil {
			return errors.New("目标镜像拉取失败")
		}
		i, e := d.ImageInspect(ctx, r.Command.TargetImage)
		if e != nil || imageDigest(r.Command.TargetImage, i.RepoDigests) != r.Command.TargetImage {
			return errDrift
		}
		return next("disable-restart", "switching", func(s *record) { s.Project = r.Project; s.TargetID = i.ID })
	case "disable-restart":
		if e = restart(ctx, d, src.ID, disabled); e != nil {
			return e
		}
		return next("stop-source", "switching", nil)
	case "stop-source":
		if src.HostConfig.RestartPolicy != disabled {
			return errDrift
		}
		if src.State.Running {
			if e = d.ContainerStop(ctx, src.ID, container.StopOptions{}); e != nil {
				return e
			}
		}
		return next("snapshot", "switching", nil)
	case "snapshot":
		if src.State.Running {
			return errDrift
		}
		var hash string
		e = lockedData(func() error { var err error; hash, err = snapshot(dataDir, journalDir); return err })
		if e != nil {
			return e
		}
		step := "rename-source"
		if r.Project != nil {
			step = "compose-version"
		}
		return next(step, "switching", func(s *record) { s.SnapshotHash = hash })
	case "rename-source":
		if src.State.Running {
			return errDrift
		}
		if src.Name != "/"+oldName {
			if e = d.ContainerRename(ctx, src.ID, oldName); e != nil {
				return e
			}
		}
		return next("create", "switching", nil)
	case "create":
		if src.State.Running || src.HostConfig.RestartPolicy != disabled {
			return errDrift
		}
		c, e := candidate()
		if errdefs.IsNotFound(e) {
			cfg, host, network, e := ops.AgentReplacement(src, r.Command.TargetImage)
			if e != nil {
				return e
			}
			if cfg.Labels == nil {
				cfg.Labels = map[string]string{}
			}
			cfg.Labels[candidateLabel] = r.Command.UpgradeID
			_, e = d.ContainerCreate(ctx, cfg, host, network, nil, stageName)
			if e != nil {
				return e
			}
			c, e = candidate()
			if e != nil {
				return e
			}
		} else if e != nil {
			return e
		}
		return next("name-candidate", "switching", func(s *record) { s.CandidateID = c.ID })
	case "name-candidate":
		c, e := candidate()
		if e != nil {
			return e
		}
		if c.Name != "/"+r.Name {
			if c.Name != "/"+stageName {
				return errDrift
			}
			if e = d.ContainerRename(ctx, c.ID, r.Name); e != nil {
				return e
			}
		}
		return next("start", "switching", nil)
	case "start":
		if src.State.Running || src.HostConfig.RestartPolicy != disabled {
			return errDrift
		}
		c, e := candidate()
		if e != nil {
			return e
		}
		if !c.State.Running {
			if e = d.ContainerStart(ctx, c.ID, container.StartOptions{}); e != nil {
				return e
			}
		}
		return next("wait-ready", "verifying", nil)
	case "wait-ready":
		c, e := candidate()
		if e != nil {
			return e
		}
		if src.State.Running {
			return errDrift
		}
		if !c.State.Running {
			return errors.New("候选 Agent 已退出")
		}
		if e = next("wait-ready", "verifying", func(s *record) { choose(s, time.Now(), true) }); e != nil {
			return e
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
			return nil
		}
	case "restore-restart":
		c, e := candidate()
		if e != nil || !c.State.Running || src.State.Running || r.Decision != "commit" {
			return errDrift
		}
		if e = restart(ctx, d, c.ID, r.Restart); e != nil {
			return e
		}
		return next("done", "committed", nil)
	case "stop-candidate":
		c, e := candidate()
		if e == nil {
			if e = restart(ctx, d, c.ID, disabled); e != nil {
				return e
			}
			if c.State.Running {
				if e = d.ContainerStop(ctx, c.ID, container.StopOptions{}); e != nil {
					return e
				}
			}
			if e = d.ContainerRemove(ctx, c.ID, container.RemoveOptions{}); e != nil {
				return e
			}
		} else if !errdefs.IsNotFound(e) {
			return e
		}
		return next("restore-data", "rolling_back", nil)
	case "restore-data":
		if r.CandidateID != "" && r.SnapshotHash != "" {
			if src.State.Running {
				return errDrift
			}
			if e = lockedData(func() error { return restore(dataDir, journalDir, r.SnapshotHash) }); e != nil {
				return e
			}
		}
		return next("restore-source", "rolling_back", nil)
	case "restore-source":
		if src.Name != "/"+r.Name {
			if e = d.ContainerRename(ctx, src.ID, r.Name); e != nil {
				return e
			}
		}
		if e = restart(ctx, d, src.ID, r.Restart); e != nil {
			return e
		}
		if !src.State.Running {
			if e = d.ContainerStart(ctx, src.ID, container.StartOptions{}); e != nil {
				return e
			}
		}
		return next("check-source", "rolling_back", nil)
	case "check-source":
		if !src.State.Running || src.State.Restarting || src.State.Dead {
			return errors.New("原 Agent 启动失败")
		}
		return next("done", "rolled_back", nil)
	default:
		return errDrift
	}
}

// Reject any other active writer, including containers using the same host
// directory through a bind mount or one of its parent directories.
func checkWriters(ctx context.Context, d *client.Client, src container.InspectResponse, r record) error {
	var data string
	for _, m := range src.Mounts {
		if m.Destination == dataDir {
			data = m.Source
		}
	}
	return checkVolumeWriters(ctx, d, data, r, func(id string) bool { return id == src.ID || id == r.CandidateID })
}
func checkVolumeWriters(ctx context.Context, d *client.Client, data string, r record, known func(string) bool) error {
	if data == "" {
		return errDrift
	}
	all, e := d.ContainerList(ctx, container.ListOptions{})
	if e != nil {
		return e
	}
	for _, c := range all {
		if known(c.ID) || c.ID == r.HelperID {
			continue
		}
		for _, m := range c.Mounts {
			if m.RW && m.Source != "" && (m.Name == r.DataVolume || m.Source == data || strings.HasPrefix(data+"/", strings.TrimRight(m.Source, "/")+"/") || strings.HasPrefix(m.Source+"/", data+"/")) {
				return errDrift
			}
		}
	}
	return nil
}
