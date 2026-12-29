package pipeline

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/control/human/pipeline/model"
)

func TestCreateTargetRejectsServerFields(t *testing.T) {
	for _, field := range []string{`"instance_id":"other"`, `"revision":99`, `"declaration_source":"ci"`, `"assigned_node":"other"`, `"assignment_mismatch":true`} {
		r := httptest.NewRequest("POST", "/", strings.NewReader(`{"project":"app","target":"prod","kind":"compose","node":"local","generation":1,`+field+"}"))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		if decodeTarget(w, r, &model.CreateTargetReq{}) || w.Code != 400 {
			t.Errorf("expected rejection of %s, got %d", field, w.Code)
		}
	}
}

func TestTokenCommandRetainsGrantScope(t *testing.T) {
	r := httptest.NewRequest("POST", "/", strings.NewReader(`{
        "id":"build","ttl_hours":12,
        "grants":[{"instance_id":"abc","project":"app","target":"prod","allow_publish":true}],
        "node_grants":[{"node":"runner","generation":8}]
    }`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	var input model.IssueTokenReq
	if !decodePipelineToken(w, r, &input) {
		t.Fatal(w.Body.String())
	}
	cmd := input.Command()
	if cmd.ID != "build" || cmd.TTLHours != 12 || len(cmd.Grants) != 1 || len(cmd.NodeGrants) != 1 {
		t.Fatal(cmd)
	}
	g, n := cmd.Grants[0], cmd.NodeGrants[0]
	if g.InstanceID != "abc" || g.Project != "app" || g.Target != "prod" || !g.AllowPublish || n.Node != "runner" || n.Generation != 8 {
		t.Fatal(cmd)
	}
}
