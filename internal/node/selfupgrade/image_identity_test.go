package selfupgrade

import (
	"strings"
	"testing"
)

func TestHostnameMount(t *testing.T) {
	id := strings.Repeat("a", 64)
	for _, v := range []struct{ root, dest, want string }{
		{"/var/lib/docker/containers/" + id + "/hostname", "/etc/hostname", id},
		{"/x/" + id + "/hostname", "/etc/hostname", ""},
		{"/var/lib/docker/containers/" + id + "/hostname", "/other", ""},
		{"/var/lib/docker/containers/" + id[:12] + "/hostname", "/etc/hostname", ""},
	} {
		if got := fromMounts(strings.NewReader("1 2 0:1 " + v.root + " " + v.dest + " rw - ext4 /dev/root rw")); got != v.want {
			t.Errorf("got %q for %s", got, v.root)
		}
	}
}
func TestDigestIsBoundToRepository(t *testing.T) {
	a := "sha256:" + strings.Repeat("a", 64)
	b := "sha256:" + strings.Repeat("b", 64)
	n := "ghcr.io/example/agent"
	refs := []string{"ghcr.io/example/other@" + a, n + "@" + b}
	if got := imageDigest(n+":v1", refs); got != n+"@"+b {
		t.Fatal(got)
	}
	if got := imageDigest(n+"@"+a, refs); got != "" {
		t.Fatal(got)
	}
	if got := imageDigest(n+":v1", append(refs, n+"@"+a)); got != "" {
		t.Fatal(got)
	}
}
