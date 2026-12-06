package selfupgrade

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

const journalDir = "/moori-upgrade"
const dataDir = "/data"

var taskID = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")
var errDrift = errors.New("现场资源与已保存的升级记录不一致")

type record struct {
	Project                                                                   *project
	SourceVersion, DataPath, RestoredID                                       string
	Command                                                                   agentwire.UpgradeCommand
	Phase, Decision, Step, Reason                                             string
	CandidateID, TargetID, SourceID, Name, ConfigHash, SnapshotHash, HelperID string
	DataVolume, JournalVolume                                                 string
	Restart                                                                   container.RestartPolicy
	Ready, Cancel, Ack                                                        bool
}

func journal(dir string, fn func(*record) error) (record, error) {
	var r record
	d, err := os.Open(dir)
	if err != nil {
		return r, err
	}
	defer d.Close()
	if err = syscall.Flock(int(d.Fd()), syscall.LOCK_EX); err != nil {
		return r, err
	}
	defer syscall.Flock(int(d.Fd()), syscall.LOCK_UN)
	name := filepath.Join(dir, "active.json")
	b, err := os.ReadFile(name)
	if err == nil {
		if err = json.Unmarshal(b, &r); err != nil {
			return r, err
		}
		if !taskID.MatchString(r.Command.UpgradeID) {
			return r, errDrift
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return r, err
	}
	if fn == nil {
		return r, nil
	}
	if err = fn(&r); err != nil {
		return r, err
	}
	body, err := json.Marshal(r)
	if err != nil {
		return r, err
	}
	if string(body) == string(b) {
		return r, nil
	}
	f, err := os.CreateTemp(dir, "record-")
	if err != nil {
		return r, err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(body)
	if err == nil {
		err = f.Sync()
	}
	ce := f.Close()
	if err != nil {
		return r, err
	}
	if ce != nil {
		return r, ce
	}
	if err = os.Rename(f.Name(), name); err != nil {
		return r, err
	}
	return r, d.Sync()
}
func applyReply(r *record, c agentwire.UpgradeCommand, proof agentwire.UpgradePoll, now time.Time) error {
	if c.UpgradeID != r.Command.UpgradeID || c.UpgradeID == "" {
		return errDrift
	}
	switch c.Action {
	case "ready":
		if r.Decision != "" || now.UnixMilli() >= r.Command.DeadlineMS {
			return nil
		}
		if r.Phase != "verifying" || r.CandidateID == "" || proof.ContainerID != r.CandidateID || c.CandidateID != r.CandidateID || proof.ImageDigest != r.Command.TargetImage || c.TargetImage != r.Command.TargetImage || proof.Version != r.Command.TargetVersion {
			return errDrift
		}
		r.Ready = true
	case "cancel":
		if r.Phase == "preparing" {
			r.Cancel = true
		}
	case "resolved":
		if r.Phase != "manual" || !fullID.MatchString(c.CandidateID) || proof.ContainerID != c.CandidateID {
			return errDrift
		}
		source := proof.ImageDigest == r.Command.SourceImage && proof.Version == r.SourceVersion
		target := proof.ImageDigest == r.Command.TargetImage && proof.Version == r.Command.TargetVersion
		if !source && !target {
			return errDrift
		}
		r.Ack = true
	case "ack":
		if r.Phase == "committed" && r.Decision == "commit" && proof.ContainerID == r.CandidateID && proof.ImageDigest == r.Command.TargetImage || (r.Phase == "rolled_back" || r.Phase == "failed") && (proof.ContainerID == r.Command.SourceContainerID || r.RestoredID != "" && proof.ContainerID == r.RestoredID) && proof.ImageDigest == r.Command.SourceImage {
			r.Ack = true
		}
	default:
		return errDrift
	}
	return nil
}
func choose(r *record, now time.Time, verified bool) {
	if r.Decision != "" {
		return
	}
	if now.UnixMilli() >= r.Command.DeadlineMS {
		r.Decision = "rollback"
		r.Phase = "rolling_back"
		r.Step = "stop-candidate"
	} else if r.Ready && verified {
		r.Decision = "commit"
		r.Step = "restore-restart"
	}
}
