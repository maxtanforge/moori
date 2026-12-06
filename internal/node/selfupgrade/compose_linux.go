package selfupgrade

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"

	"github.com/docker/docker/api/types/container"
)

// This explicitly registered, same-path bind is a private, node-owned deployment
// directory. The last Compose file is a literal single-service version override.
const projectDir = "/opt/moori-agent"
const versionFile = projectDir + "/moori-version.json"

var projectName = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,62}$")

type project struct {
	Name, Service          string
	Files, Env             []string
	SourceHash, TargetHash string
}

func managed(c container.InspectResponse) (*project, error) {
	l := c.Config.Labels
	wd := l["com.docker.compose.project.working_dir"]
	if wd != projectDir || l["io.moori.agent.version-source"] != versionFile {
		return nil, errDrift
	}
	var bound bool
	for _, m := range c.Mounts {
		if m.Type == "bind" && m.RW && m.Destination == wd && m.Source == wd {
			bound = true
		}
	}
	if !bound {
		return nil, errDrift
	}
	p := &project{Name: l["com.docker.compose.project"], Service: l["com.docker.compose.service"], Files: strings.Split(l["com.docker.compose.project.config_files"], ",")}
	if !projectName.MatchString(p.Name) || !projectName.MatchString(p.Service) || len(p.Files) < 2 || p.Files[len(p.Files)-1] != versionFile {
		return nil, errDrift
	}
	if e := l["com.docker.compose.project.environment_file"]; e != "" && e != "/dev/null" {
		p.Env = strings.Split(e, ",")
	}
	if err := p.checkFiles(); err != nil {
		return nil, err
	}
	return p, nil
}
func (p project) checkFiles() error {
	for _, n := range append(append([]string{}, p.Files...), p.Env...) {
		if filepath.Dir(n) != projectDir || filepath.Clean(n) != n {
			return errDrift
		}
		f, e := os.Lstat(n)
		if e != nil || !f.Mode().IsRegular() || f.Size() > 1<<20 {
			return errDrift
		}
	}
	for _, n := range []string{projectDir + "/.git", projectDir + "/.gitmodules"} {
		if _, e := os.Lstat(n); !errors.Is(e, os.ErrNotExist) {
			return errDrift
		}
	}
	return nil
}
func (p project) run(ctx context.Context, overlay []byte, args ...string) ([]byte, error) {
	if e := p.checkFiles(); e != nil {
		return nil, e
	}
	a := []string{"--host", "unix:///var/run/docker.sock", "compose", "--project-directory", projectDir, "-p", p.Name}
	if len(p.Env) == 0 {
		a = append(a, "--env-file", "/dev/null")
	} else {
		for _, e := range p.Env {
			a = append(a, "--env-file", e)
		}
	}
	for _, f := range p.Files {
		a = append(a, "-f", f)
	}
	if overlay != nil {
		a = append(a, "-f", "-")
	}
	cmd := exec.CommandContext(ctx, "/usr/local/bin/docker", append(a, args...)...)
	cmd.Dir = projectDir
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/root"}
	cmd.Stdin = bytes.NewReader(overlay)
	b, e := cmd.Output()
	if e != nil {
		return nil, errors.New("Compose 项目配置或服务重建失败")
	}
	return b, nil
}
func (p project) version(ref string) []byte {
	b, _ := json.Marshal(map[string]any{"services": map[string]any{p.Service: map[string]string{"image": ref}}})
	return append(b, '\n')
}
func (p project) verifyVersion(ref string) bool {
	b, e := os.ReadFile(versionFile)
	if e != nil {
		return false
	}
	var a, w any
	if json.Unmarshal(b, &a) != nil || json.Unmarshal(p.version(ref), &w) != nil {
		return false
	}
	return reflect.DeepEqual(a, w)
}
func (p project) config(ctx context.Context, overlay []byte, ref string) (map[string]any, string, error) {
	b, e := p.run(ctx, overlay, "config", "--format", "json")
	if e != nil {
		return nil, "", e
	}
	var m map[string]any
	if json.Unmarshal(b, &m) != nil {
		return nil, "", errDrift
	}
	services, _ := m["services"].(map[string]any)
	service, _ := services[p.Service].(map[string]any)
	if service == nil || service["image"] != ref {
		return nil, "", errDrift
	}
	canonical, e := json.Marshal(m)
	if e != nil {
		return nil, "", e
	}
	h := sha256.Sum256(canonical)
	delete(service, "image")
	return m, hex.EncodeToString(h[:]), nil
}
func (p *project) preflight(ctx context.Context, c container.InspectResponse, source, target string) error {
	if !p.verifyVersion(source) {
		return errDrift
	}
	b, e := p.run(ctx, nil, "config", "--hash", p.Service)
	if e != nil {
		return e
	}
	fields := strings.Fields(string(b))
	if len(fields) != 2 || fields[0] != p.Service || fields[1] != c.Config.Labels["com.docker.compose.config-hash"] {
		return errDrift
	}
	before, s, e := p.config(ctx, nil, source)
	if e != nil {
		return e
	}
	if !p.matchesMounts(before, c) {
		return errDrift
	}
	after, t, e := p.config(ctx, p.version(target), target)
	if e != nil || !reflect.DeepEqual(before, after) {
		return errDrift
	}
	p.SourceHash = s
	p.TargetHash = t
	return nil
}
func (p project) switchVersion(ctx context.Context, from, to, fromHash, toHash string) error {
	if p.verifyVersion(to) {
		_, h, e := p.config(ctx, nil, to)
		if e != nil || h != toHash {
			return errDrift
		}
		return nil
	}
	_, h, e := p.config(ctx, nil, from)
	if e != nil || h != fromHash || !p.verifyVersion(from) {
		return errDrift
	}
	f, e := os.CreateTemp(projectDir, ".moori-version-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	_, e = f.Write(p.version(to))
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	if e = os.Rename(f.Name(), versionFile); e != nil {
		return e
	}
	if e = syncDirectory(projectDir); e != nil {
		return e
	}
	_, h, e = p.config(ctx, nil, to)
	if e != nil || h != toHash {
		return errDrift
	}
	return nil
}
