package installation

import (
	"bufio"
	"errors"
	"io"
	"path"
	"regexp"
	"strings"
)

var fullID = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Docker mounts its generated hostname, hosts and resolver files from a per-container directory.
func fromMounts(r io.Reader) (string, error) {
	var found string
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 4096), 1<<20)
	for scan.Scan() {
		fields := strings.Fields(scan.Text())
		if len(fields) < 10 {
			continue
		}
		parent := path.Dir(fields[3])
		id := path.Base(parent)
		switch fields[4] {
		case "/etc/hostname", "/etc/hosts", "/etc/resolv.conf":
		default:
			continue
		}
		if path.Base(fields[3]) == path.Base(fields[4]) && path.Base(path.Dir(parent)) == "containers" && fullID.MatchString(id) {
			if found != "" && found != id {
				return "", errors.New("inconsistent Docker container mounts")
			}
			found = id
		}
	}
	return found, scan.Err()
}
