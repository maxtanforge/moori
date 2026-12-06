package composefiles

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxtanforge/moori/internal/core/release"
	"github.com/maxtanforge/moori/internal/node/executor"
)

var serviceName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

// Services validates an ordered group with the trusted local Compose CLI.
func (s *Sources) Services(ctx context.Context, dockerPath string, snapshot Snapshot) ([]string, error) {
	return s.ServicesWithGrants(ctx, dockerPath, snapshot, nil)
}

func (s *Sources) ServicesWithGrants(ctx context.Context, dockerPath string, snapshot Snapshot, grants map[string]string) ([]string, error) {
	return s.services(ctx, dockerPath, snapshot, grants, (*exec.Cmd).Run)
}

func (s *Sources) services(ctx context.Context, dockerPath string, snapshot Snapshot, grants map[string]string, run func(*exec.Cmd) error) ([]string, error) {
	model, err := s.projectModel(ctx, dockerPath, snapshot, grants, run)
	if err != nil {
		return nil, err
	}
	return slices.Sorted(maps.Keys(model.Services)), nil
}

func (s *Sources) projectModel(ctx context.Context, dockerPath string, snapshot Snapshot, grants map[string]string, run func(*exec.Cmd) error) (*projectModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd, cleanup, err := s.command(ctx, dockerPath, snapshot, "--profile", "*", "config", "--format", "json", "--no-path-resolution")
	if err != nil {
		return nil, err
	}
	defer cleanup()
	output := serviceOutput{limit: maxResultBytes}
	cmd.Stdout = &output
	if err := run(cmd); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("Docker Compose 未通过整组源文件校验，请核对配置和变量")
	}
	return validateProjectModel(output.data.Bytes(), s.project, grants)
}

// Apply fixes the selected source revision and starts its existing Compose
// project. Only Compose itself determines which services need replacement.
func (s *Sources) Apply(ctx context.Context, dockerPath, revision string, forceRecreate bool) error {
	return s.ApplyWithGrants(ctx, dockerPath, revision, forceRecreate, nil, true)
}

func (s *Sources) ApplyWithGrants(ctx context.Context, dockerPath, revision string, forceRecreate bool, grants map[string]string, existing bool) error {
	snapshot, err := s.Read()
	if err != nil {
		return err
	}
	if snapshot.Revision != revision {
		return ErrConflict
	}
	model, err := s.projectModel(ctx, dockerPath, snapshot, grants, (*exec.Cmd).Run)
	if err != nil {
		return err
	}
	owner := ""
	if s.managed {
		owner = filepath.Base(s.root)
	}
	files := make([]string, len(s.paths))
	for i, path := range s.paths {
		files[i] = filepath.Join(s.root, filepath.FromSlash(path))
	}
	source := executor.SourceIdentity{Files: files, WorkingDir: filepath.Dir(files[0]), Managed: s.managed}
	refs, err := executor.PrepareProjectVolumes(ctx, dockerPath, s.project, model.Volumes, executor.ProjectVolumePolicy{Owner: owner, RequireExisting: existing, Source: &source})
	if err != nil {
		return err
	}
	if len(refs) > 0 {
		for name := range model.Services {
			row := model.readOnlyOverrides[name]
			row.Labels = map[string]string{executor.SourceGroupLabel: source.Digest()}
			model.readOnlyOverrides[name] = row
		}
	}
	return s.apply(ctx, dockerPath, snapshot, forceRecreate, volumeOverlay{Volumes: refs, Services: model.readOnlyOverrides}, func(cmd *exec.Cmd) (bool, error) {
		if err := cmd.Start(); err != nil {
			return false, err
		}
		return true, cmd.Wait()
	})
}

func (s *Sources) apply(ctx context.Context, dockerPath string, snapshot Snapshot, forceRecreate bool, override volumeOverlay, run func(*exec.Cmd) (bool, error)) error {
	timeout := 125 * time.Second
	if s.managed {
		timeout = 15 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	args := []string{"up", "--detach", "--no-build", "--pull", "missing", "--wait", "--wait-timeout", "120"}
	if forceRecreate {
		args = append(args, "--force-recreate")
	}
	cmd, cleanup, err := s.command(ctx, dockerPath, snapshot, args...)
	if err != nil {
		return err
	}
	defer cleanup()
	if len(override.Volumes) > 0 {
		staged := slices.Index(cmd.Args, "-f")
		overlay := filepath.Join(filepath.Dir(cmd.Args[staged+1]), "volumes.json")
		data, err := json.Marshal(override)
		if err != nil {
			return err
		}
		if err := os.WriteFile(overlay, data, 0600); err != nil {
			return err
		}
		cmd.Args = slices.Insert(cmd.Args, len(cmd.Args)-len(args), "-f", overlay)
	}
	started, err := run(cmd)
	if err == nil {
		return nil
	}
	if started {
		return executor.ErrOutcomeUnknown
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return errors.New("无法启动 Docker Compose 应用")
}

// Stage the exact validated bytes so Compose cannot reopen mutable source paths
// while it parses them.
func (s *Sources) command(ctx context.Context, dockerPath string, snapshot Snapshot, action ...string) (*exec.Cmd, func(), error) {
	if dockerPath == "" {
		return nil, nil, errors.New("Docker Compose 未配置")
	}
	if len(snapshot.Files) != len(s.paths) {
		return nil, nil, ErrInvalidSource
	}
	for i, file := range snapshot.Files {
		if file.Path != s.paths[i] || len(file.Content) > maxFileBytes {
			return nil, nil, ErrInvalidSource
		}
	}
	if err := validateDocuments(snapshot); err != nil {
		return nil, nil, err
	}
	localPath, err := filepath.Localize(s.paths[0])
	if err != nil {
		return nil, nil, ErrInvalidSource
	}
	projectDir := filepath.Join(s.root, filepath.Dir(localPath))
	dir, err := os.MkdirTemp("", "moori-compose-")
	if err != nil {
		return nil, nil, errors.New("无法准备 Docker Compose 校验文件")
	}
	cleanup := func() { _ = os.RemoveAll(dir) }
	args := []string{"--host", "unix:///var/run/docker.sock", "compose", "--env-file", os.DevNull,
		"--project-directory", projectDir, "-p", s.project}
	for i, file := range snapshot.Files {
		temp := filepath.Join(dir, fmt.Sprintf("compose-%d.yaml", i))
		if err := os.WriteFile(temp, []byte(file.Content), 0600); err != nil {
			cleanup()
			return nil, nil, errors.New("无法准备 Docker Compose 校验文件")
		}
		args = append(args, "-f", temp)
	}
	cmd := exec.CommandContext(ctx, dockerPath, append(args, action...)...)
	cmd.Dir = projectDir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME")}
	cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	cmd.WaitDelay = 5 * time.Second
	configureProcess(cmd)
	return cmd, cleanup, nil
}

type serviceMountOverlay struct {
	Volumes []executor.ComposeVolumeMount `json:"volumes,omitempty"`
	Labels  map[string]string             `json:"labels,omitempty"`
}
type volumeOverlay struct {
	Volumes  map[string]executor.VolumeDefinition `json:"volumes"`
	Services map[string]serviceMountOverlay       `json:"services,omitempty"`
}

type lifecycleHook struct{ Privileged bool }

type projectService struct {
	Volumes      []executor.ComposeVolumeMount
	Labels       map[string]string
	VolumesFrom  []string `json:"volumes_from"`
	VolumeDriver string   `json:"volume_driver"`
	UseAPISocket bool     `json:"use_api_socket"`
	Privileged   bool
	CapAdd       []string `json:"cap_add"`
	Devices      []json.RawMessage
	DeviceRules  []string        `json:"device_cgroup_rules"`
	GPUs         json.RawMessage `json:"gpus"`
	Deploy       struct {
		Resources struct {
			Reservations struct{ Devices []json.RawMessage }
		}
	}
	PostStart []lifecycleHook `json:"post_start"`
	PreStop   []lifecycleHook `json:"pre_stop"`
}

func (s projectService) validateMountAuthority() error {
	if len(s.VolumesFrom) > 0 || s.VolumeDriver != "" || s.UseAPISocket {
		return errors.New("Compose 服务使用了不支持的挂载配置")
	}
	if s.Privileged || slices.Contains(s.PostStart, lifecycleHook{true}) || slices.Contains(s.PreStop, lifecycleHook{true}) {
		return errors.New("Compose 服务不能使用特权模式或特权生命周期钩子")
	}
	for _, capability := range s.CapAdd {
		switch strings.TrimPrefix(strings.ToUpper(capability), "CAP_") {
		case "SYS_ADMIN", "ALL":
			return errors.New("Compose 服务不能授予系统挂载权限")
		}
	}
	if len(s.Devices) > 0 || len(s.DeviceRules) > 0 || len(s.Deploy.Resources.Reservations.Devices) > 0 || len(s.GPUs) > 0 && string(s.GPUs) != "null" && string(s.GPUs) != "[]" {
		return errors.New("Compose 服务不能直接访问宿主设备")
	}
	return nil
}

type projectModel struct {
	readOnlyOverrides map[string]serviceMountOverlay
	Services          map[string]projectService
	Volumes           map[string]executor.VolumeDefinition
}

func validateProjectModel(data []byte, project string, grants map[string]string) (*projectModel, error) {
	var model projectModel
	if err := json.Unmarshal(data, &model); err != nil || len(model.Services) == 0 || len(model.Services) > 512 {
		return nil, errors.New("Docker Compose 返回了无效的项目配置")
	}
	var raw struct {
		Volumes map[string]map[string]json.RawMessage
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	required := map[string]string{}
	model.readOnlyOverrides = map[string]serviceMountOverlay{}
	for key, def := range model.Volumes {
		for field := range raw.Volumes[key] {
			if field != "name" && field != "external" {
				return nil, fmt.Errorf("卷 %q 不支持 %s 配置", key, field)
			}
		}
		if !serviceName.MatchString(key) {
			return nil, errors.New("无效的卷标识")
		}
		if def.External {
			required[def.Name] = "ro"
		} else if def.Name != "" && def.Name != project+"_"+key {
			return nil, errors.New("项目私有卷不可指定其他物理卷名")
		}
	}
	for name, svc := range model.Services {
		if _, reserved := svc.Labels[executor.SourceGroupLabel]; reserved {
			return nil, errors.New("reserved Compose source identity label")
		}
		if !serviceName.MatchString(name) {
			return nil, errors.New("Docker Compose 返回了无效的服务名称")
		}
		if err := svc.validateMountAuthority(); err != nil {
			return nil, err
		}
		for _, m := range svc.Volumes {
			if m.Type == "tmpfs" {
				continue
			}
			def, ok := model.Volumes[m.Source]
			if m.Type != "volume" || !ok || m.Source == "" {
				return nil, errors.New("Compose 服务只允许挂载已声明的命名卷或 tmpfs")
			}
			if def.External {
				if !m.ReadOnly {
					required[def.Name] = "rw"
					continue
				}
				if strings.Contains(m.Target, "$") || strings.Contains(m.Volume.Subpath, "$") {
					return nil, errors.New("只读共享卷路径不能包含美元符号")
				}
				overlay := model.readOnlyOverrides[name]
				overlay.Volumes = append(overlay.Volumes, m.WithoutCopy())
				model.readOnlyOverrides[name] = overlay
			}
		}
	}
	if err := release.CheckVolumeGrants(required, grants); err != nil {
		return nil, err
	}
	return &model, nil
}

type serviceOutput struct {
	data  bytes.Buffer
	limit int
}

func (b *serviceOutput) Write(data []byte) (int, error) {
	if len(data) > b.limit-b.data.Len() {
		return 0, errors.New("Docker Compose 服务列表过大")
	}
	return b.data.Write(data)
}
