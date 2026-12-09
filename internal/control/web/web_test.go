package web

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/control/human"
	"github.com/maxtanforge/moori/internal/control/storage"
)

func TestConsoleFavicon(t *testing.T) {
	mux := http.NewServeMux()
	Mount(mux)

	icon := httptest.NewRecorder()
	mux.ServeHTTP(icon, httptest.NewRequest("GET", "https://control/favicon.ico", nil))
	if icon.Code != http.StatusOK || icon.Header().Get("Content-Type") != "image/x-icon" {
		t.Fatalf("favicon response: status %d, content type %q", icon.Code, icon.Header().Get("Content-Type"))
	}
	if !bytes.HasPrefix(icon.Body.Bytes(), []byte{0, 0, 1, 0}) {
		t.Fatal("favicon is not an ICO image")
	}
}

func TestConsoleSessionOverHTTPS(t *testing.T) {
	ctx := context.Background()
	s, err := storage.Open(ctx, filepath.Join(t.TempDir(), "control.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	admin, err := s.InitializeAdmin(ctx, "admin", "initial admin test password", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateHumanUser(ctx, "operator", "initial test password"); err != nil {
		t.Fatal(err)
	}
	if err := s.RegisterTarget(ctx, "team", "production"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetProjectMember(ctx, admin, "team", "operator", "viewer"); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	Mount(mux)
	human.Mount(mux, s, human.ViewOptions{})
	server := httptest.NewTLSServer(mux)
	defer server.Close()
	client := server.Client()
	client.Jar, err = cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	invoke := func(method, path, body string, want int) *http.Response {
		t.Helper()
		r, err := http.NewRequest(method, server.URL+path, bytes.NewBufferString(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Origin", server.URL)
		r.Header.Set("Content-Type", "application/json")
		res, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		if res.StatusCode != want {
			t.Fatalf("%s %s: %d", method, path, res.StatusCode)
		}
		return res
	}
	invoke("GET", "/api/v1/auth/me", "", 401)
	invoke("POST", "/api/v1/auth/login", `{"username":"operator","password":"initial test password"}`, 204)
	invoke("GET", "/api/v1/auth/me", "", 200)
	res := invoke("GET", "/api/v1/projects", "", 200)
	var page storage.CatalogPage[storage.ProjectSummary]
	if err := json.NewDecoder(res.Body).Decode(&page); err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 1 || page.Items[0].ID != "team" {
		t.Fatalf("catalog: %+v", page)
	}
	invoke("POST", "/api/v1/auth/logout", `{}`, 204)
	invoke("GET", "/api/v1/projects", "", 401)
}
