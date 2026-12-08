package installation

import (
	"strings"
	"testing"
)

func TestDockerHostnameMountIdentifiesContainer(t *testing.T) {
	id := strings.Repeat("a", 64)
	root := "/var/lib/docker/containers/" + id + "/hostname"
	for _, tc := range []struct{ source, target, want string }{
		{root, "/etc/hostname", id},
		{root, "/etc/hosts", ""},
		{strings.TrimSuffix(root, "hostname") + "hosts", "/etc/hosts", id},
		{strings.TrimSuffix(root, "hostname") + "resolv.conf", "/etc/resolv.conf", id},
		{"/other/" + id + "/hostname", "/etc/hostname", ""},
		{"/etc/hostname", "/etc/hostname", ""},
	} {
		mount := "1 2 0:1 " + tc.source + " " + tc.target + " rw - ext4 /dev/root rw"
		got, err := fromMounts(strings.NewReader(mount))
		if err != nil || got != tc.want {
			t.Fatalf("%s: got %q (%v), want %q", mount, got, err, tc.want)
		}
	}

	ambiguous := "1 2 0:1 " + root + " /etc/hostname rw - ext4 /dev/root rw\n" +
		"2 3 0:1 /var/lib/docker/containers/" + strings.Repeat("b", 64) + "/hosts /etc/hosts rw - ext4 /dev/root rw"
	if _, err := fromMounts(strings.NewReader(ambiguous)); err == nil {
		t.Fatal("accepted conflicting identities")
	}
}
