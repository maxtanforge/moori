//go:build linux && moori_upgrade_acceptance

package selfupgrade

import (
	"context"
	"crypto/rand"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/errdefs"
	"github.com/maxtanforge/moori/internal/node/localinv"
	"github.com/maxtanforge/moori/internal/transport/agentwire"
)

// Run in a disposable test runner with only the private journal volume and
// Docker socket mounted. The writer under test owns its own separate volume.
func TestDockerSupervisor(t *testing.T) {
	src, dst, jv := os.Getenv("MOORI_TEST_SOURCE"), os.Getenv("MOORI_TEST_TARGET"), os.Getenv("MOORI_TEST_JOURNAL")
	if src == "" && dst == "" && jv == "" {
		t.Skip("requires disposable Docker acceptance installation")
	}
	if !sameRepository(src, dst) || src == dst || jv == "" {
		t.Fatal("provide distinct pinned source/target and a dedicated journal volume")
	}
	files, e := os.ReadDir(journalDir)
	if e != nil || len(files) != 0 {
		t.Fatal("requires an empty mounted journal")
	}
	d, closeDocker, e := localinv.DialClient()
	if e != nil {
		t.Fatal(e)
	}
	defer closeDocker()
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
	defer cancel()
	cli := func(args ...string) string {
		out, e := exec.CommandContext(ctx, "docker", args...).CombinedOutput()
		if e != nil {
			t.Fatalf("docker %s: %v", args[0], e)
		}
		return strings.TrimSpace(string(out))
	}
	task := strings.ToLower(rand.Text())
	name := "moori-fixture-" + task
	data := name + "-data"
	cli("volume", "create", data)
	defer exec.Command("docker", "volume", "rm", data).Run()
	var install *project
	var id, witness string
	if os.Getenv("MOORI_TEST_INSTALL") == "compose" {
		install, id, witness = composeFixture(t, ctx, name, data, jv, src)
		defer exec.Command("docker", "compose", "--project-directory", projectDir, "-p", name, "-f", install.Files[0], "-f", versionFile, "down", "--volumes").Run()
	} else {
		id = cli("run", "-d", "--name", name, "--restart=unless-stopped", "--mount", "type=volume,source="+data+",target=/data", "--mount", "type=volume,source="+jv+",target=/moori-upgrade", "--entrypoint", "/bin/sh", src, "-c", "touch /data/agent.db.lock; exec sleep 600")
		defer exec.Command("docker", "rm", "-f", id).Run()
	}
	defer exec.Command("docker", "rm", "-f", "moori-upgrade-"+task).Run()
	cli("exec", id, "sh", "-c", "echo original >/data/agent.db; echo wal >/data/agent.db-wal")
	c, e := d.ContainerInspect(ctx, id)
	if e != nil {
		t.Fatal(e)
	}
	if install != nil {
		install, e = managed(c)
		if e != nil {
			t.Fatal(e)
		}
	}
	var dataPath string
	for _, m := range c.Mounts {
		if m.Destination == dataDir {
			dataPath = m.Source
		}
	}
	hash, e := fingerprint(c)
	if e != nil {
		t.Fatal(e)
	}
	deadline := time.Now().Add(3 * time.Minute)
	if os.Getenv("MOORI_TEST_DECISION") == "timeout" {
		deadline = time.Now().Add(45 * time.Second)
	}
	r, e := journal(journalDir, func(s *record) error {
		*s = record{Project: install, DataPath: dataPath, Command: agentwire.UpgradeCommand{Action: "start", UpgradeID: task, SourceImage: src, SourceContainerID: id, TargetImage: dst, TargetVersion: "fixture", DeadlineMS: deadline.UnixMilli()}, Phase: "preparing", Step: "pull", Name: strings.TrimPrefix(c.Name, "/"), DataVolume: data, JournalVolume: jv, ConfigHash: hash, Restart: c.HostConfig.RestartPolicy, SourceID: c.Image}
		return nil
	})
	if e != nil {
		t.Fatal(e)
	}
	for _, v := range strings.Fields(os.Getenv("MOORI_TEST_INTERRUPTS")) {
		if !taskID.MatchString(v) {
			t.Fatal("invalid interrupt point")
		}
		if e = os.WriteFile(filepath.Join(journalDir, "interrupt-"+v), nil, 0600); e != nil {
			t.Fatal(e)
		}
	}
	n := New(d, "/data/agent.db")
	if e = n.launch(ctx, r); e != nil {
		t.Fatal(e)
	}
	wait := func(phase string) record {
		t.Helper()
		for ctx.Err() == nil {
			rec, e := journal(journalDir, nil)
			if e != nil {
				t.Fatal(e)
			}
			if rec.Phase == phase {
				return rec
			}
			if rec.Phase == "manual" || rec.Phase == "failed" {
				t.Fatalf("unexpected %s at %s", rec.Phase, rec.Step)
			}
			time.Sleep(200 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %s", phase)
		return record{}
	}
	r = wait("verifying")
	for _, step := range []string{"wait-ready", "compose-wait"} {
		for _, side := range []string{"before", "after"} {
			for ctx.Err() == nil {
				_, e := os.Stat(filepath.Join(journalDir, "interrupt-"+side+"-"+step))
				if os.IsNotExist(e) {
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
		}
	}
	if !fullID.MatchString(r.CandidateID) {
		t.Fatal("missing candidate ID")
	}
	defer exec.Command("docker", "rm", "-f", r.CandidateID).Run()
	old, e := d.ContainerInspect(ctx, id)
	if e != nil && (install == nil || !errdefs.IsNotFound(e)) || e == nil && (old.State.Running || old.HostConfig.RestartPolicy.Name != "no") {
		t.Fatal("source still owns data/restart policy")
	}
	if os.Getenv("MOORI_TEST_DECISION") == "commit" {
		_, e = journal(journalDir, func(s *record) error {
			return applyReply(s, agentwire.UpgradeCommand{UpgradeID: task, Action: "ready", CandidateID: r.CandidateID, TargetImage: dst}, agentwire.UpgradePoll{ContainerID: r.CandidateID, ImageDigest: dst, Version: "fixture"}, time.Now())
		})
		if e != nil {
			t.Fatal(e)
		}
		r = wait("committed")
	} else {
		cli("exec", r.CandidateID, "sh", "-c", "echo migrated >/data/agent.db; rm /data/agent.db-wal; touch /data/candidate-only")
		if os.Getenv("MOORI_TEST_DECISION") != "timeout" {
			if e = d.ContainerStop(ctx, r.CandidateID, container.StopOptions{}); e != nil {
				t.Fatal(e)
			}
		}
		r = wait("rolled_back")
		if install != nil {
			id = r.RestoredID
		}
		if cli("exec", id, "cat", "/data/agent.db") != "original" || cli("exec", id, "cat", "/data/agent.db-wal") != "wal" {
			t.Fatal("data and WAL were not restored")
		}
		cli("exec", id, "test", "!", "-e", "/data/candidate-only")
	}
	if install != nil {
		if _, e := install.run(ctx, nil, "up", "-d"); e != nil {
			t.Fatal(e)
		}
		witnessNow, e := install.run(ctx, nil, "ps", "-q", "witness")
		if e != nil || strings.TrimSpace(string(witnessNow)) != witness {
			t.Fatal("dependency changed during upgrade")
		}
		current, e := install.run(ctx, nil, "ps", "-q", install.Service)
		if e != nil {
			t.Fatal(e)
		}
		live, e := d.ContainerInspect(ctx, strings.TrimSpace(string(current)))
		if e != nil {
			t.Fatal(e)
		}
		want := src
		if r.Phase == "committed" {
			want = dst
		}
		if live.Config.Image != want || volume(live, dataDir) != data || volume(live, journalDir) != jv {
			t.Fatal("original Compose up changed version or mounts")
		}
	}
	// The final result must be replayable across helper restarts before cleanup.
	cli("restart", r.HelperID)
	again, e := journal(journalDir, nil)
	if e != nil || again.Decision != r.Decision || again.Phase != r.Phase {
		t.Fatal("terminal result changed after helper restart")
	}
	markers, _ := filepath.Glob(filepath.Join(journalDir, "interrupt-*"))
	if len(markers) != 0 {
		t.Fatalf("unreached interruption boundaries: %v", markers)
	}
}
