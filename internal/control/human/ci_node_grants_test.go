package human

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxtanforge/moori/internal/control/storage"
)

func TestCINodeGrantAdminRoutes(t *testing.T) {
	server, store := mountLocalResources(t, ViewOptions{})
	admin := adminSession(t, server)
	if err := store.EnsureLocalExecutor(t.Context()); err != nil {
		t.Fatal(err)
	}
	request := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, server.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", server.URL)
		req.AddCookie(admin)
		w := httptest.NewRecorder()
		server.Config.Handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s returned %d %s", method, path, w.Code, w.Body)
		}
		return w
	}
	tokens := "/api/v1/ci/tokens"
	grant := tokens + "/pipe/node-grants/local"
	for _, body := range []string{
		`{"id":"pipe","ttl_hours":0}`,
		`{"id":"pipe","ttl_hours":26281}`,
		`{"id":"pipe","ttl_hours":1,"grants":[{"project":"p","target":"test"}]}`,
		`{"id":"pipe","ttl_hours":1,"node_grants":[{"node":"local","generation":0}]}`,
		`{"id":"pipe","ttl_hours":1,"node_grants":[{"node":"local","generation":1},{"node":"local","generation":1}]}`,
	} {
		request(http.MethodPost, tokens, body, http.StatusBadRequest)
	}
	request(http.MethodPost, tokens, `{"id":"pipe","ttl_hours":26280,"node_grants":[{"node":"local","generation":1}]}`, 201)
	checkNodes := func(want int) {
		t.Helper()
		var listing struct {
			Items []storage.CIPipelineToken `json:"items"`
		}
		w := request(http.MethodGet, tokens, "", 200)
		if err := json.Unmarshal(w.Body.Bytes(), &listing); err != nil {
			t.Fatal(err)
		}
		if len(listing.Items) != 1 || len(listing.Items[0].NodeGrants) != want {
			t.Fatal(w.Body)
		}
	}
	checkNodes(1)
	request(http.MethodDelete, grant, `{"node":"local","generation":2}`, 409)
	checkNodes(1)
	request(http.MethodDelete, grant, `{"node":"local","generation":1}`, 204)
	checkNodes(0)
	request(http.MethodPut, grant, `{"node":"local","generation":1}`, 204)
	checkNodes(1)
	record := tokens + "/pipe/record"
	request(http.MethodDelete, record, "", 409)
	checkNodes(1)
	request(http.MethodDelete, tokens+"/pipe", "", 204)
	request(http.MethodDelete, record, "", 204)
	request(http.MethodDelete, record, "", 204)
	page := request(http.MethodGet, tokens, "", 200)
	var listing storage.CatalogPage[storage.CIPipelineToken]
	if err := json.Unmarshal(page.Body.Bytes(), &listing); err != nil || len(listing.Items) != 0 {
		t.Fatalf("deleted token still listed: %s (%v)", page.Body, err)
	}
	request(http.MethodPost, tokens, `{"id":"pipe","ttl_hours":24}`, 409)
}
