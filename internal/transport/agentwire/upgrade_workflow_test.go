package agentwire

import "testing"

func TestUpgradeWorkflowURL(t *testing.T) {
	for _, raw := range []string{"https://git.example/team/project/actions", "http://gitea:3000/org/repo", "https://[::1]:8443/actions"} {
		if got := UpgradeWorkflowURL("external-compose", raw); got != raw {
			t.Errorf("expected %s, got %s", raw, got)
		}
		if got := UpgradeWorkflowURL("compose", raw); got != "" {
			t.Fatal(got)
		}
	}
	for _, raw := range []string{"", "javascript:alert(1)", "//git.example/p", "http:///p", "https://user:token@host/p", "https://git.example/action?token=private", "https://git.example/actions#credentials", "https://host?", "https://host#", "https://safe.example\\@other.example/a", "https://host:70000/a", "https://git.example/a\nheader", "https://host with space/path"} {
		if got := UpgradeWorkflowURL("external-compose", raw); got != "" {
			t.Errorf("accepted %q", raw)
		}
	}
}
