package selfupgrade

import (
	"bufio"
	_ "crypto/sha256"
	"io"
	"path"
	"regexp"
	"strings"

	"github.com/distribution/reference"
)

var fullID = regexp.MustCompile("^[0-9a-f]{64}$")

// Docker mounts its generated hostname file from a per-container directory.
// A configurable hostname or container label on its own is not identity proof.
func fromMounts(r io.Reader) string {
	scan := bufio.NewScanner(r)
	for scan.Scan() {
		f := strings.Fields(scan.Text())
		if len(f) < 10 || f[4] != "/etc/hostname" {
			continue
		}
		parent := path.Dir(f[3])
		id := path.Base(parent)
		if path.Base(f[3]) == "hostname" && path.Base(path.Dir(parent)) == "containers" && fullID.MatchString(id) {
			return id
		}
	}
	return ""
}

func imageDigest(configured string, refs []string) string {
	name, err := reference.ParseNormalizedNamed(configured)
	if err != nil {
		return ""
	}
	var match string
	for _, r := range refs {
		n, err := reference.ParseNormalizedNamed(r)
		if err != nil || n.Name() != name.Name() {
			continue
		}
		d, ok := n.(reference.Digested)
		if !ok || d.Digest().Algorithm() != "sha256" {
			continue
		}
		if want, ok := name.(reference.Digested); ok && want.Digest() != d.Digest() {
			continue
		}
		candidate := n.Name() + "@" + d.Digest().String()
		if match != "" && match != candidate {
			return ""
		}
		match = candidate
	}
	return match
}
