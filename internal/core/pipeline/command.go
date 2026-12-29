// Package pipeline owns the rules for issuing scoped deployment credentials.
package pipeline

import (
	"regexp"

	"github.com/maxtanforge/go-frame/bizerror"
	"github.com/maxtanforge/go-frame/collection"
)

const (
	MaxTTLHours = 3 * 365 * 24
	MaxGrants   = 50
)

var ErrInvalidIssue = bizerror.New("invalid_token_issue", "Invalid pipeline token or grants")
var tokenID = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)

type TargetGrant struct {
	InstanceID   string `json:"instance_id,omitempty"`
	Project      string `json:"project"`
	Target       string `json:"target"`
	AllowPublish bool   `json:"allow_publish"`
}

type NodeGrant struct {
	Node       string `json:"node"`
	Generation int64  `json:"generation"`
}

// IssueCommand has no actor field. The caller supplies the authenticated session separately.
type IssueCommand struct {
	ID         string
	TTLHours   int
	Grants     []TargetGrant
	NodeGrants []NodeGrant
}

// Validate checks a request independently of HTTP. The transaction must also
// check the current target instances, node generations and administrator role.
func (c IssueCommand) Validate() error {
	if !tokenID.MatchString(c.ID) || c.TTLHours < 1 || c.TTLHours > MaxTTLHours || len(c.Grants) > MaxGrants || len(c.NodeGrants) > MaxGrants {
		return ErrInvalidIssue
	}
	if _, err := collection.IndexBy(c.Grants, func(g TargetGrant) string { return g.Target }); err != nil {
		return ErrInvalidIssue
	}
	if _, err := collection.IndexBy(c.NodeGrants, func(g NodeGrant) string { return g.Node }); err != nil {
		return ErrInvalidIssue
	}
	return nil
}
