package nodeops

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
)

func checkRuntimeFingerprints(current container.InspectResponse, expected map[string]string, instance string) error {
	if len(expected) == 0 {
		return nil
	}
	observed, err := runtimeFingerprints(current, expected, instance)
	if err != nil {
		return err
	}
	for _, key := range slices.Sorted(maps.Keys(expected)) {
		if expected[key] != observed[key] {
			return fmt.Errorf("Git-declared runtime field %s differs from Docker; values are redacted", key)
		}
	}
	return nil
}

func runtimeFingerprints(current container.InspectResponse, fields map[string]string, instance string) (map[string]string, error) {
	result := map[string]string{}
	if len(fields) == 0 {
		return result, nil
	}
	if current.Config == nil || current.ContainerJSONBase == nil || current.HostConfig == nil {
		return nil, errors.New("cannot verify Git-declared runtime against Docker")
	}
	host := current.HostConfig
	env := map[string]string{}
	for _, v := range current.Config.Env {
		k, _, _ := strings.Cut(v, "=")
		env[k] = v
	}
	for key := range fields {
		var value any
		switch {
		case key == "restart":
			value = host.RestartPolicy
		case key == "ports":
			bindings := []string{}
			for port, list := range host.PortBindings {
				for _, b := range list {
					bindings = append(bindings, fmt.Sprintf("%s/%s/%s", port, b.HostIP, b.HostPort))
				}
			}
			slices.Sort(bindings)
			value = bindings
		case key == "volumes":
			values := []string{}
			for _, v := range current.Mounts {
				if v.Type == mount.TypeVolume {
					values = append(values, fmt.Sprintf("%s:%s:%t", v.Name, v.Destination, v.RW))
				}
			}
			slices.Sort(values)
			value = values
		case key == "networks":
			if current.NetworkSettings == nil {
				return nil, errors.New("cannot verify Git-declared networks against Docker")
			}
			value = slices.Sorted(maps.Keys(current.NetworkSettings.Networks))
		case key == "resources.memory_bytes":
			value = host.Memory
		case key == "resources.nano_cpus":
			value = host.NanoCPUs
		case key == "resources.pids":
			value = host.PidsLimit
		case strings.HasPrefix(key, "environment."):
			if v, ok := env[strings.TrimPrefix(key, "environment.")]; ok {
				value = v
			}
		case strings.HasPrefix(key, "labels."):
			if v, ok := current.Config.Labels[strings.TrimPrefix(key, "labels.")]; ok {
				value = v
			}
		default:
			return nil, errors.New("unknown Git-declared runtime field")
		}
		data, err := json.Marshal([]any{instance, key, value})
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(data)
		result[key] = hex.EncodeToString(sum[:])
	}
	return result, nil
}
