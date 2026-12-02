//go:build linux && moori_upgrade_acceptance

package selfupgrade

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func composeFixture(t *testing.T, ctx context.Context, name, data, journalVol, src string) (*project, string, string) {
	t.Helper()
	entries, e := os.ReadDir(projectDir)
	if e != nil || len(entries) != 0 {
		t.Fatal("mount an empty same-path /opt/moori-agent directory into the disposable test runner")
	}
	p := &project{Name: name, Service: "agent", Files: []string{projectDir + "/compose.json", versionFile}}
	service := map[string]any{"image": src, "restart": "unless-stopped", "entrypoint": []string{"/bin/sh"}, "command": []string{"-c", "touch /data/agent.db.lock; exec sleep 600"}, "volumes": []string{"data:/data", "journal:/moori-upgrade", projectDir + ":" + projectDir}, "labels": map[string]string{"io.moori.agent.version-source": versionFile}, "depends_on": []string{"witness"}}
	cfg := map[string]any{"services": map[string]any{"agent": service, "witness": map[string]any{"image": src, "entrypoint": []string{"sleep"}, "command": []string{"600"}}}, "volumes": map[string]any{"data": map[string]any{"external": true, "name": data}, "journal": map[string]any{"external": true, "name": journalVol}}}
	b, e := json.Marshal(cfg)
	if e != nil {
		t.Fatal(e)
	}
	for file, content := range map[string][]byte{p.Files[0]: b, versionFile: p.version(src)} {
		f, e := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { os.Remove(file) })
		_, e = f.Write(content)
		ce := f.Close()
		if e != nil || ce != nil {
			t.Fatal(e, ce)
		}
	}
	if _, e = p.run(ctx, nil, "up", "-d"); e != nil {
		t.Fatal(e)
	}
	id, e := p.run(ctx, nil, "ps", "-q", "agent")
	if e != nil {
		t.Fatal(e)
	}
	witness, e := p.run(ctx, nil, "ps", "-q", "witness")
	if e != nil {
		t.Fatal(e)
	}
	return p, strings.TrimSpace(string(id)), strings.TrimSpace(string(witness))
}
