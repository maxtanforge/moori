package selfupgrade

import (
	"os"
	"testing"
)

func TestHostPIDAloneIsNotIdentity(t *testing.T) {
	f, e := os.CreateTemp(t.TempDir(), "mountinfo-")
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if id := fromMounts(f); id != "" {
		t.Fatalf("identified a container without kernel mount evidence: %s", id)
	}
}
