package nodeops

import (
	"path"
	"strings"

	"github.com/docker/docker/api/types/container"
)

func duplicateMountTargets(host *container.HostConfig) bool {
	seen := make(map[string]bool)
	add := func(value string) bool {
		target := path.Clean(value)
		if seen[target] {
			return false
		}
		seen[target] = true
		return true
	}
	for _, spec := range host.Binds {
		parts := strings.SplitN(spec, ":", 3)
		target := parts[0]
		if len(parts) > 1 {
			target = parts[1]
		}
		if !add(target) {
			return true
		}
	}
	for _, item := range host.Mounts {
		if !add(item.Target) {
			return true
		}
	}
	for target := range host.Tmpfs {
		if !add(target) {
			return true
		}
	}
	return false
}
