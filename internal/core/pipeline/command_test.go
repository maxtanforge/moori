package pipeline

import (
	"errors"
	"testing"
)

func TestIssueCommand(t *testing.T) {
	valid := IssueCommand{ID: "build-1", TTLHours: MaxTTLHours, Grants: []TargetGrant{{Target: "a"}, {Target: "b"}}, NodeGrants: []NodeGrant{{Node: "local", Generation: 1}}}
	if err := valid.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*IssueCommand){
		func(c *IssueCommand) { c.ID = "invalid id" },
		func(c *IssueCommand) { c.TTLHours = 0 },
		func(c *IssueCommand) { c.TTLHours++ },
		func(c *IssueCommand) { c.Grants = append(c.Grants, TargetGrant{Target: "a", AllowPublish: true}) },
		func(c *IssueCommand) { c.NodeGrants = append(c.NodeGrants, NodeGrant{Node: "local", Generation: 2}) },
	} {
		cmd := valid
		change(&cmd)
		if !errors.Is(cmd.Validate(), ErrInvalidIssue) {
			t.Errorf("accepted invalid issue command: %+v", cmd)
		}
	}
}
