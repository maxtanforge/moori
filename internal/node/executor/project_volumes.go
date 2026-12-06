package executor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
)

type VolumeDefinition struct {
	Name     string `json:"name,omitempty"`
	External bool   `json:"external,omitempty"`
}

var volumeName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}$`)

const projectVolumeOwnerLabel = "io.moori.compose.owner"

func scopedVolumeName(project, owner, key string) string {
	return fmt.Sprintf("moori-compose-%x", sha256.Sum256([]byte(project+"\x00"+owner+"\x00"+key)))
}

// SourceIdentity identifies an independently authorized ordered source group.
type SourceIdentity struct {
	WorkingDir string
	Files      []string
	Managed    bool
}

const SourceGroupLabel = "io.moori.compose.source-group"

func (s SourceIdentity) Digest() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(s.Files, "\x00"))))
}

type ProjectVolumePolicy struct {
	Owner           string
	RequireExisting bool
	ExistingKeys    []string
	Source          *SourceIdentity
}

type volumeCLI func(context.Context, ...string) ([]byte, error)

// PrepareProjectVolumes checks the entire set before creating any new storage.
// The returned declarations use external lookup so Compose cannot repair a
// missing volume by silently creating an empty replacement during up.
func PrepareProjectVolumes(ctx context.Context, dockerPath, project string, volumes map[string]VolumeDefinition, policy ProjectVolumePolicy) (map[string]VolumeDefinition, error) {
	run := func(ctx context.Context, args ...string) ([]byte, error) {
		args = append([]string{"--host", "unix:///var/run/docker.sock"}, args...)
		cmd := exec.CommandContext(ctx, dockerPath, args...)
		cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME")}
		return cmd.Output()
	}
	return prepareProjectVolumes(ctx, project, volumes, policy, run)
}

func prepareProjectVolumes(ctx context.Context, project string, volumes map[string]VolumeDefinition, policy ProjectVolumePolicy, run volumeCLI) (map[string]VolumeDefinition, error) {
	owner := policy.Owner
	if len(volumes) == 0 {
		return nil, nil
	}
	refs := make(map[string]VolumeDefinition, len(volumes))
	pending := []string{}
	seen := map[string]bool{}
	var attached map[string]bool
	for _, key := range sortedVolumeKeys(volumes) {
		existing := policy.RequireExisting || slices.Contains(policy.ExistingKeys, key)
		v := volumes[key]
		if !v.External {
			expected := project + "_" + key
			if v.Name != "" && v.Name != expected {
				return nil, errors.New("private volume cannot override its Docker name")
			}
			v.Name = expected
			if owner != "" {
				v.Name = scopedVolumeName(project, owner, key)
			}
		}
		if !volumeName.MatchString(key) || !volumeName.MatchString(v.Name) {
			return nil, errors.New("invalid Docker volume name")
		}
		found, err := projectVolumeExists(ctx, v.Name, run)
		if err != nil {
			return nil, err
		}
		legacy := false
		if existing && !v.External && (!found || owner == "") {
			if attached == nil {
				attached, err = attachedProjectVolumes(ctx, project, policy.Source, run)
				if err != nil {
					return nil, err
				}
			}
			candidate := project + "_" + key
			if !attached[candidate] {
				return nil, fmt.Errorf("cannot verify project attachment of historical volume %q", candidate)
			}
			v.Name = candidate
			found, err = projectVolumeExists(ctx, candidate, run)
			if err != nil {
				return nil, err
			}
			legacy = true
		}
		if seen[v.Name] {
			return nil, errors.New("duplicate Docker volume name")
		}
		seen[v.Name] = true
		if found {
			if !existing && !v.External && owner == "" {
				return nil, fmt.Errorf("new project volume %q already exists", v.Name)
			}
			if err := inspectProjectVolume(ctx, project, key, owner, legacy, v, run); err != nil {
				return nil, err
			}
		} else if existing || v.External {
			return nil, fmt.Errorf("required Docker volume %q is missing", v.Name)
		} else {
			pending = append(pending, key)
		}
		refs[key] = VolumeDefinition{Name: v.Name, External: true}
	}
	for _, key := range pending {
		v := VolumeDefinition{Name: refs[key].Name}
		args := []string{"volume", "create", "--driver", "local", "--label", "com.docker.compose.project=" + project, "--label", "com.docker.compose.volume=" + key}
		if owner != "" {
			args = append(args, "--label", projectVolumeOwnerLabel+"="+owner)
		}
		if _, err := run(ctx, append(args, "--", v.Name)...); err != nil {
			return nil, fmt.Errorf("cannot create Docker volume %q", v.Name)
		}
		if err := inspectProjectVolume(ctx, project, key, owner, false, v, run); err != nil {
			return nil, err
		}
	}
	return refs, nil
}

// Inspect only resource identity, never container environment or secret data.
func attachedProjectVolumes(ctx context.Context, project string, source *SourceIdentity, run volumeCLI) (map[string]bool, error) {
	out, err := run(ctx, "ps", "-aq", "--no-trunc", "--filter", "label=com.docker.compose.project="+project)
	ids := strings.Fields(string(out))
	if err != nil || len(ids) == 0 || len(ids) > 512 {
		return nil, errors.New("cannot confirm project containers for existing private volumes")
	}
	expected := make(map[string]bool, len(ids))
	for _, id := range ids {
		expected[id] = true
	}
	format := `{"ID":{{json .Id}},"Project":{{json (index .Config.Labels "com.docker.compose.project")}},"WorkingDir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"Files":{{json (index .Config.Labels "com.docker.compose.project.config_files")}},"SourceGroup":{{json (index .Config.Labels "io.moori.compose.source-group")}},"Mounts":{{json .Mounts}}}`
	args := append([]string{"container", "inspect", "--format", format, "--"}, ids...)
	out, err = run(ctx, args...)
	if err != nil {
		return nil, errors.New("cannot inspect project volume attachments")
	}
	dec := json.NewDecoder(bytes.NewReader(out))
	attached := map[string]bool{}
	for {
		var row struct {
			ID, Project, WorkingDir, Files, SourceGroup string
			Mounts                                      []struct{ Type, Name string }
		}
		err := dec.Decode(&row)
		if err == io.EOF {
			break
		}
		if err != nil || !expected[row.ID] || row.Project != project {
			return nil, errors.New("project membership changed during volume verification")
		}
		delete(expected, row.ID)
		if source != nil {
			if row.WorkingDir != source.WorkingDir {
				return nil, errors.New("project working directory does not match the selected source")
			}
			if !source.Managed && row.Files != strings.Join(source.Files, ",") && row.SourceGroup != source.Digest() {
				return nil, errors.New("project containers do not match the selected Compose source group")
			}
		}
		for _, mount := range row.Mounts {
			if mount.Type == "volume" {
				attached[mount.Name] = true
			}
		}
	}
	if len(expected) > 0 {
		return nil, errors.New("incomplete project container inspection")
	}
	return attached, nil
}

func projectVolumeExists(ctx context.Context, name string, run volumeCLI) (bool, error) {
	out, err := run(ctx, "volume", "ls", "--filter", "name="+name, "--format", "{{.Name}}")
	if err != nil {
		return false, errors.New("cannot list Docker volumes")
	}
	return slices.Contains(strings.Fields(string(out)), name), nil
}

func sortedVolumeKeys(items map[string]VolumeDefinition) []string {
	keys := make([]string, 0, len(items))
	for k := range items {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

func inspectProjectVolume(ctx context.Context, project, key, owner string, legacy bool, v VolumeDefinition, run volumeCLI) error {
	out, err := run(ctx, "volume", "inspect", "--format", "{{json .}}", "--", v.Name)
	var record struct {
		Name, Driver, Scope string
		Options             map[string]string
		Labels              map[string]string
	}
	if err != nil || json.Unmarshal(out, &record) != nil || record.Name != v.Name || record.Driver != "local" || record.Scope != "local" || len(record.Options) != 0 {
		return fmt.Errorf("volume %q must exist on this node with the plain local driver", v.Name)
	}
	if !v.External && !(record.Labels[projectVolumeOwnerLabel] == owner || legacy && record.Labels[projectVolumeOwnerLabel] == "") {
		return fmt.Errorf("volume %q belongs to another project instance", v.Name)
	}
	if !v.External && (record.Labels["com.docker.compose.project"] != project || record.Labels["com.docker.compose.volume"] != key) {
		return fmt.Errorf("volume %q is not owned by this project", v.Name)
	}
	return nil
}

// ComposeVolumeMount represents a normalized named-volume mount in a trusted
// override.
type ComposeVolumeMount struct {
	Type        string `json:"type"`
	Source      string `json:"source"`
	Target      string `json:"target"`
	ReadOnly    bool   `json:"read_only"`
	Consistency string `json:"consistency,omitempty"`
	Volume      struct {
		NoCopy  bool   `json:"nocopy,omitempty"`
		Subpath string `json:"subpath,omitempty"`
	} `json:"volume"`
}

func (m ComposeVolumeMount) WithoutCopy() ComposeVolumeMount {
	m.Volume.NoCopy = true
	return m
}

// Compiled release documents contain validated short mount strings. Preserve
// all other fields, including any materialized per-service secret references.
func pinComposeVolumes(document string, refs map[string]VolumeDefinition) (string, error) {
	var doc map[string]json.RawMessage
	if err := json.Unmarshal([]byte(document), &doc); err != nil {
		return "", err
	}
	var volumes map[string]VolumeDefinition
	if err := json.Unmarshal(doc["volumes"], &volumes); err != nil {
		return "", err
	}
	var services map[string]map[string]json.RawMessage
	if err := json.Unmarshal(doc["services"], &services); err != nil {
		return "", err
	}
	for _, service := range services {
		if service["volumes"] == nil {
			continue
		}
		var mounts []string
		if err := json.Unmarshal(service["volumes"], &mounts); err != nil {
			return "", err
		}
		pinned := make([]any, 0, len(mounts))
		for _, m := range mounts {
			parts := strings.Split(m, ":")
			if len(parts) == 3 && parts[2] == "ro" && volumes[parts[0]].External {
				mount := ComposeVolumeMount{Type: "volume", Source: parts[0], Target: parts[1], ReadOnly: true}
				pinned = append(pinned, mount.WithoutCopy())
			} else {
				pinned = append(pinned, m)
			}
		}
		data, err := json.Marshal(pinned)
		if err != nil {
			return "", err
		}
		service["volumes"] = data
	}
	data, err := json.Marshal(services)
	if err != nil {
		return "", err
	}
	doc["services"] = data
	doc["volumes"], err = json.Marshal(refs)
	if err != nil {
		return "", err
	}
	encoded, err := json.Marshal(doc)
	return string(encoded), err
}
