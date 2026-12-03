package nodeops

import (
	"maps"

	"github.com/maxtanforge/moori/internal/core/registry"
)

// ContainerReleaseConfig patches only the supplied environment variables and
// labels. A nil value removes the override, while an empty string is a value.
type ContainerReleaseConfig struct {
	Environment map[string]*string `json:"environment,omitempty"`
	Labels      map[string]*string `json:"labels,omitempty"`
}

func (c *ContainerReleaseConfig) Empty() bool {
	return c == nil || len(c.Environment) == 0 && len(c.Labels) == 0
}

func (c *ContainerReleaseConfig) Validate() error {
	if !c.Empty() && !(ContainerEdit{Environment: c.Environment, Labels: c.Labels}).valid() {
		return ErrInvalid
	}
	return nil
}

func (c *ContainerReleaseConfig) Apply(edit *ContainerEdit) {
	if c.Empty() {
		return
	}
	edit.Environment = mergeReleaseFields(edit.Environment, c.Environment)
	edit.Labels = mergeReleaseFields(edit.Labels, c.Labels)
}

func mergeReleaseFields(old, patch map[string]*string) map[string]*string {
	if len(patch) == 0 {
		return old
	}
	merged := make(map[string]*string, len(old)+len(patch))
	maps.Copy(merged, old)
	maps.Copy(merged, patch)
	return merged
}

func (c *ContainerReleaseConfig) Fields() map[string]string {
	if c.Empty() {
		return nil
	}
	return (&ContainerEdit{Environment: c.Environment, Labels: c.Labels}).DeclaredRuntimeFields()
}

func ContainerReleaseImage(value string) (registry.Image, error) {
	image, err := registry.ParseImage(value)
	if err != nil || image.Digest == "" || image.Host+"/"+image.Repository+"@"+image.Digest != value {
		return registry.Image{}, ErrInvalid
	}
	return image, nil
}

func (r Request) validateContainerRelease() error {
	if _, err := ContainerReleaseImage(r.Image); err != nil {
		return err
	}
	if !resourceName.MatchString(r.Name) ||
		r.Project != "" && !resourceName.MatchString(r.Project) ||
		r.Target != "" && (r.Project == "" || !resourceName.MatchString(r.Target)) ||
		r.RegistryID != "" && !resourceName.MatchString(r.RegistryID) ||
		r.ComposeSource != nil || r.Edit != nil || r.ForceRecreate || (r.Container != "" && !fullID.MatchString(r.Container)) ||
		r.Tail != 0 || r.ImageID != "" || r.ExpectedImageID != nil || r.Overwrite {
		return ErrInvalid
	}
	return nil
}
