package identity

import (
	"github.com/maxtanforge/moori/internal/transport/nodeidentity"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func invitation(t *testing.T) string {
	t.Helper()
	authority, err := nodeidentity.LoadAuthority(filepath.Join(t.TempDir(), "authority"))
	if err != nil {
		t.Fatal(err)
	}
	return authority.Invitation(strings.Repeat("A", 43))
}

func TestReadCredential(t *testing.T) {
	p := filepath.Join(t.TempDir(), "credential")
	want := invitation(t)
	if e := os.WriteFile(p, []byte(want+"\n"), 0600); e != nil {
		t.Fatal(e)
	}
	got, e := ReadCredential(p)
	if e != nil || got != want {
		t.Fatalf("%q %v", got, e)
	}
	os.WriteFile(p, []byte("bad token"), 0600)
	if _, e := ReadCredential(p); e == nil {
		t.Fatal("invalid accepted")
	}
}

func TestReadAgentToken(t *testing.T) {
	token := invitation(t)
	if got, err := ParseAgentToken(" " + token + "\n"); got != token || err != nil {
		t.Fatal("valid token rejected")
	}
	for _, malformed := range []string{"", strings.Repeat("A", 43), "https://example.com", token + "A", token[:len(token)-1] + "B"} {
		if got, err := ParseAgentToken(malformed); got != "" || err == nil || malformed != "" && strings.Contains(err.Error(), malformed) {
			t.Fatal("malformed token accepted or echoed")
		}
	}
}
