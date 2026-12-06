package selfupgrade

import "github.com/docker/docker/api/types/container"

func (p project) matchesMounts(rendered map[string]any, c container.InspectResponse) bool {
	services, _ := rendered["services"].(map[string]any)
	s, _ := services[p.Service].(map[string]any)
	entries, _ := s["volumes"].([]any)
	if len(entries) != len(c.Mounts) {
		return false
	}
	declared, _ := rendered["volumes"].(map[string]any)
	used := make(map[string]bool)
	for _, entry := range entries {
		v, ok := entry.(map[string]any)
		if !ok {
			return false
		}
		target, _ := v["target"].(string)
		src, _ := v["source"].(string)
		kind, _ := v["type"].(string)
		readOnly, _ := v["read_only"].(bool)
		if src == "" || target == "" || used[target] {
			return false
		}
		used[target] = true
		if kind == "volume" {
			spec, _ := declared[src].(map[string]any)
			src, _ = spec["name"].(string)
			if src == "" {
				return false
			}
		} else if kind != "bind" {
			return false
		}
		found := false
		for _, m := range c.Mounts {
			if m.Destination != target {
				continue
			}
			if string(m.Type) != kind || m.RW == readOnly {
				return false
			}
			if kind == "bind" && m.Source != src || kind == "volume" && m.Name != src {
				return false
			}
			found = true
		}
		if !found {
			return false
		}
	}
	return true
}
