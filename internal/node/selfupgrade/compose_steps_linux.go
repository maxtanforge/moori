package selfupgrade

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
)

func composeStep(ctx context.Context, d *client.Client, r record) error {
	p := r.Project
	rows, e := d.ContainerList(ctx, container.ListOptions{All: true, Filters: filters.NewArgs(filters.Arg("label", "com.docker.compose.project="+p.Name), filters.Arg("label", "com.docker.compose.service="+p.Service))})
	if e != nil {
		return e
	}
	if len(rows) > 1 {
		return errDrift
	}
	var live container.InspectResponse
	if len(rows) == 1 {
		live, e = d.ContainerInspect(ctx, rows[0].ID)
		if e != nil {
			return e
		}
		if live.Config == nil || live.HostConfig == nil || live.State == nil || volume(live, dataDir) != r.DataVolume || volume(live, journalDir) != r.JournalVolume {
			return errDrift
		}
		if live.ID == r.Command.SourceContainerID {
			h, e := fingerprint(live)
			if e != nil || h != r.ConfigHash {
				return errDrift
			}
		} else if live.Image != r.TargetID && !(r.Decision == "rollback" && live.Image == r.SourceID) {
			return errDrift
		}
		if r.CandidateID != "" && live.Image == r.TargetID && live.ID != r.CandidateID {
			return errDrift
		}
	}
	update := func(step, phase string, extra func(*record)) error {
		acceptanceFault("after", r.Step)
		_, e := journal(journalDir, func(s *record) error {
			if s.Command != r.Command || s.Step != r.Step {
				return errDrift
			}
			s.Step = step
			s.Phase = phase
			if extra != nil {
				extra(s)
			}
			return nil
		})
		return e
	}
	// list of other writers includes any container that escaped the project/service filter.
	if e = checkVolumeWriters(ctx, d, r.DataPath, r, func(id string) bool { return len(rows) == 1 && id == live.ID }); e != nil {
		return e
	}
	switch r.Step {
	case "compose-version":
		if len(rows) != 1 || live.State.Running || live.ID != r.Command.SourceContainerID {
			return errDrift
		}
		if e = p.switchVersion(ctx, r.Command.SourceImage, r.Command.TargetImage, p.SourceHash, p.TargetHash); e != nil {
			return e
		}
		return update("compose-up", "switching", nil)
	case "compose-up", "compose-restore-up":
		rollback := r.Step == "compose-restore-up"
		ref, hash, image := r.Command.TargetImage, p.TargetHash, r.TargetID
		if rollback {
			ref, hash, image = r.Command.SourceImage, p.SourceHash, r.SourceID
		}
		_, h, e := p.config(ctx, nil, ref)
		if e != nil || h != hash {
			return errDrift
		}
		if len(rows) == 0 || live.Image != image || !live.State.Running {
			if rollback && len(rows) == 1 && live.Image == image && live.State.ExitCode != 0 {
				return errors.New("原 Agent 启动失败")
			}
			if !rollback && time.Now().UnixMilli() >= r.Command.DeadlineMS {
				return errors.New("候选 Agent 未按时重连")
			}
			if _, e = p.run(ctx, nil, "up", "-d", "--no-deps", "--no-build", "--pull", "never", p.Service); e != nil {
				return e
			}
			// Re-read Docker and check the resulting container on a fresh pass.
			return nil
		}
		b, e := p.run(ctx, nil, "config", "--hash", p.Service)
		if e != nil {
			return e
		}
		f := strings.Fields(string(b))
		if len(f) != 2 || live.Config.Labels["com.docker.compose.config-hash"] != f[1] {
			return errDrift
		}
		if rollback {
			return update("done", "rolled_back", func(s *record) { s.RestoredID = live.ID })
		}
		return update("compose-wait", "verifying", func(s *record) { s.CandidateID = live.ID })
	case "compose-wait":
		if len(rows) != 1 || live.ID != r.CandidateID || !live.State.Running {
			return errors.New("候选 Agent 已退出")
		}
		if e = update("compose-wait", "verifying", func(s *record) {
			choose(s, time.Now(), true)
			if s.Decision == "commit" {
				s.Step = "done"
				s.Phase = "committed"
			} else if s.Decision == "rollback" {
				s.Step = "compose-stop-candidate"
			}
		}); e != nil {
			return e
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
			return nil
		}
	case "compose-stop-candidate":
		if len(rows) == 1 && live.Image == r.TargetID {
			if e = restart(ctx, d, live.ID, container.RestartPolicy{Name: "no"}); e != nil {
				return e
			}
			if live.State.Running {
				if e = d.ContainerStop(ctx, live.ID, container.StopOptions{}); e != nil {
					return e
				}
			}
		}
		return update("compose-restore-version", "rolling_back", nil)
	case "compose-restore-version":
		if e = p.switchVersion(ctx, r.Command.TargetImage, r.Command.SourceImage, p.TargetHash, p.SourceHash); e != nil {
			return e
		}
		return update("compose-restore-data", "rolling_back", nil)
	case "compose-restore-data":
		if len(rows) == 1 && live.State.Running {
			return errDrift
		}
		if r.SnapshotHash != "" {
			if e = lockedData(func() error { return restore(dataDir, journalDir, r.SnapshotHash) }); e != nil {
				return e
			}
		}
		if len(rows) == 1 && live.Image == r.TargetID {
			if e = d.ContainerRemove(ctx, live.ID, container.RemoveOptions{}); e != nil && !errdefs.IsNotFound(e) {
				return e
			}
		}
		if len(rows) == 1 && live.ID == r.Command.SourceContainerID {
			if e = restart(ctx, d, live.ID, r.Restart); e != nil {
				return e
			}
		}
		return update("compose-restore-up", "rolling_back", nil)
	default:
		return errDrift
	}
}
