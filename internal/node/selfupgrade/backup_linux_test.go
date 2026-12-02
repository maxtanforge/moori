package selfupgrade

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRestoreWholeVolumeAfterCandidateWrites(t *testing.T) {
	data, dest := t.TempDir(), t.TempDir()
	for _, name := range []string{"agent.db", "agent.db-wal", "node-cert"} {
		if e := os.WriteFile(filepath.Join(data, name), []byte(name), 0600); e != nil {
			t.Fatal(e)
		}
	}
	h, e := snapshot(data, dest)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(data, "new-file"), []byte("new"), 0600); e != nil {
		t.Fatal(e)
	}
	if e = restore(data, dest, "bad hash"); e == nil {
		t.Fatal("corrupt snapshot accepted")
	}
	if _, e = os.Stat(filepath.Join(data, "new-file")); e != nil {
		t.Fatal("data removed before hash verification")
	}
	if e = restore(data, dest, h); e != nil {
		t.Fatal(e)
	}
	if _, e = os.Stat(filepath.Join(data, "new-file")); !os.IsNotExist(e) {
		t.Fatal(e)
	}
	for _, n := range []string{"agent.db", "agent.db-wal", "node-cert"} {
		b, e := os.ReadFile(filepath.Join(data, n))
		if e != nil || string(b) != n {
			t.Fatal(n, e)
		}
	}
}
