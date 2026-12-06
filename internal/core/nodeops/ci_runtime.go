package nodeops

// DeclaredRuntimeFields identifies the configuration owned by the declaration.
// Discovered values and image defaults do not confer ownership.
func (e *ContainerEdit) DeclaredRuntimeFields() map[string]string {
	keys := map[string]string{}
	if e == nil {
		return keys
	}
	for _, item := range []struct {
		name    string
		managed bool
	}{
		{"restart", e.Restart != nil}, {"ports", e.Ports != nil}, {"volumes", e.Volumes != nil || e.ExternalVolumes != nil}, {"networks", e.Networks != nil},
	} {
		if item.managed {
			keys[item.name] = ""
		}
	}
	if r := e.Resources; r != nil {
		if r.MemoryBytes != nil {
			keys["resources.memory_bytes"] = ""
		}
		if r.NanoCPUs != nil {
			keys["resources.nano_cpus"] = ""
		}
		if r.PIDs != nil {
			keys["resources.pids"] = ""
		}
	}
	for k := range e.Environment {
		keys["environment."+k] = ""
	}
	for k := range e.Labels {
		keys["labels."+k] = ""
	}
	return keys
}
