package release

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

type resource struct {
	Name     string `yaml:"name,omitempty" json:"name,omitempty"`
	External bool   `yaml:"external,omitempty" json:"external,omitempty"`
}

var dockerResourceName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

func validateResources(items map[string]resource, kind string) error {
	if len(items) > 64 {
		return fmt.Errorf("expected at most 64 named %ss", kind)
	}
	names := make(map[string]bool)
	for key, item := range items {
		if !serviceName.MatchString(key) {
			return fmt.Errorf("invalid %s key", kind)
		}
		if item.Name == "" && !item.External {
			continue
		}
		if !item.External || !dockerResourceName.MatchString(item.Name) {
			return fmt.Errorf("external %s requires an explicit Docker name", kind)
		}
		if kind == "network" && (strings.EqualFold(item.Name, "host") || strings.EqualFold(item.Name, "none") || strings.EqualFold(item.Name, "bridge")) {
			return fmt.Errorf("external network must be a user-defined bridge network")
		}
		if names[item.Name] {
			return fmt.Errorf("duplicate Docker %s name", kind)
		}
		names[item.Name] = true
	}
	return nil
}

func validateNetworks(doc compose) error {
	if err := validateResources(doc.Networks, "network"); err != nil {
		return err
	}
	for _, svc := range doc.Services {
		if len(svc.Networks) > 64 {
			return fmt.Errorf("expected at most 64 networks per service")
		}
		seen := make(map[string]bool)
		for _, key := range svc.Networks {
			if _, ok := doc.Networks[key]; !ok || seen[key] {
				return fmt.Errorf("service networks must reference distinct declared networks")
			}
			seen[key] = true
		}
	}
	return nil
}

// ExternalResources returns the concrete Docker names in a compiled release.
func ExternalResources(document string) (volumes, networks []string, err error) {
	var doc compose
	if err := json.Unmarshal([]byte(document), &doc); err != nil {
		return nil, nil, err
	}
	return externalNames(doc.Volumes), externalNames(doc.Networks), nil
}

func hasExternalResource(items map[string]resource) bool {
	for _, item := range items {
		if item.External {
			return true
		}
	}
	return false
}

func externalNames(items map[string]resource) []string {
	var names []string
	for _, item := range items {
		if item.External {
			names = append(names, item.Name)
		}
	}
	slices.Sort(names)
	return names
}

// RequiredVolumeGrants returns the strongest mount access requested for each
// external Docker volume. A declaration without a mount still requires access.
func (r Release) RequiredVolumeGrants() (map[string]string, error) {
	var doc compose
	if err := json.Unmarshal([]byte(r.document), &doc); err != nil {
		return nil, err
	}
	modes := make(map[string]string)
	for _, v := range doc.Volumes {
		if v.External {
			modes[v.Name] = "ro"
		}
	}
	for _, svc := range doc.Services {
		for _, mount := range svc.Volumes {
			parts := strings.Split(mount, ":")
			if v := doc.Volumes[parts[0]]; v.External && (len(parts) != 3 || parts[2] != "ro") {
				modes[v.Name] = "rw"
			}
		}
	}
	return modes, nil
}

func CheckVolumeGrants(required, granted map[string]string) error {
	for name, mode := range required {
		if granted[name] != "rw" && !(mode == "ro" && granted[name] == "ro") {
			return fmt.Errorf("external volume %q requires %s authorization", name, mode)
		}
	}
	return nil
}

func (r Release) ValidateVolumeGrants(granted map[string]string) error {
	required, err := r.RequiredVolumeGrants()
	if err != nil {
		return err
	}
	return CheckVolumeGrants(required, granted)
}
