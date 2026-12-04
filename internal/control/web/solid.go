package web

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"
)

// The checked-in placeholder allows source-only Go builds.
//
//go:embed all:dist
var consoleBuild embed.FS

var solidNodeID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
var solidResourceID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`)
var solidContainerID = regexp.MustCompile(`^[a-f0-9]{64}$`)
var solidTemplateID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
var solidEnvironmentID = regexp.MustCompile(`^(~\.{1,2}|[A-Za-z0-9_.:-]{1,128})$`)
var solidGeneration = regexp.MustCompile(`^[1-9]\d{0,14}$`)
var solidUpgradeID = regexp.MustCompile(`^[a-z0-9]{1,128}$`)
var solidOperationID = regexp.MustCompile(`^[a-f0-9]{32}$`)

func mountSolid(mux *http.ServeMux, root bool) {
	dir, _ := fs.Sub(consoleBuild, "dist/bundle")
	_, entryErr := fs.Stat(dir, "index.html")
	servePage := func(w http.ResponseWriter, r *http.Request) {
		consoleHeaders(w)
		if entryErr != nil {
			http.Error(w, "Console assets missing. Build them with make frontend before compiling Moori.", http.StatusServiceUnavailable)
			return
		}
		http.ServeFileFS(w, r, dir, "index.html")
	}
	if root {
		mux.HandleFunc("GET /{$}", servePage)
	}
	for _, route := range []string{
		"/ui/pipelines", "/ui/pipelines/tokens", "/ui/pipelines/new", "/ui/pipelines/workflow",
		"/ui/nodes", "/ui/account", "/ui/users", "/ui/audit", "/ui/alerts", "/ui/webhooks",
		"/ui/webhooks/new", "/ui/templates", "/ui/templates/new", "/ui/projects", "/ui/registries",
	} {
		mux.HandleFunc("GET "+route, servePage)
	}
	for _, suffix := range []string{"", "/edit"} {
		mux.HandleFunc("GET /ui/pipelines/environments/{project}/{target}"+suffix, func(w http.ResponseWriter, r *http.Request) {
			project, target := r.PathValue("project"), r.PathValue("target")
			if !solidEnvironmentID.MatchString(project) || !solidEnvironmentID.MatchString(target) {
				http.NotFound(w, r)
				return
			}
			servePage(w, r)
		})
	}
	for _, part := range []string{"new", "{version}/deploy"} {
		mux.HandleFunc("GET /ui/templates/{template}/versions/"+part, func(w http.ResponseWriter, r *http.Request) {
			id, version := r.PathValue("template"), r.PathValue("version")
			if !solidTemplateID.MatchString(id) || (part != "new" && !solidGeneration.MatchString(version)) {
				http.NotFound(w, r)
				return
			}
			servePage(w, r)
		})
	}
	for _, suffix := range []string{"", "/deployments/{deployment}", "/deployments/{deployment}/logs", "/deployments/{deployment}/edit", "/deployments/{deployment}/redeploy"} {
		mux.HandleFunc("GET /ui/projects/{project}"+suffix, func(w http.ResponseWriter, r *http.Request) {
			project, deployment := r.PathValue("project"), r.PathValue("deployment")
			if !solidEnvironmentID.MatchString(project) || (suffix != "" && !solidEnvironmentID.MatchString(deployment)) {
				http.NotFound(w, r)
				return
			}
			servePage(w, r)
		})
	}
	mux.HandleFunc("GET /ui/nodes/{id}/{view}", func(w http.ResponseWriter, r *http.Request) {
		id, view := r.PathValue("id"), r.PathValue("view")
		switch view {
		case "overview", "containers", "compose", "images", "networks", "volumes", "host", "monitor", "operations":
		case "upgrades":
			if id == "local" {
				http.NotFound(w, r)
				return
			}
		default:
			http.NotFound(w, r)
			return
		}
		if !solidNodeID.MatchString(id) {
			http.NotFound(w, r)
			return
		}
		servePage(w, r)
	})
	mux.HandleFunc("GET /ui/nodes/{id}/containers/new", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !solidNodeID.MatchString(id) {
			http.NotFound(w, r)
			return
		}
		servePage(w, r)
	})
	for _, suffix := range []string{"", "/logs", "/term", "/monitor", "/specs", "/redeploy", "/deployments"} {
		mux.HandleFunc("GET /ui/nodes/{id}/containers/{container}"+suffix, func(w http.ResponseWriter, r *http.Request) {
			id, target := r.PathValue("id"), r.PathValue("container")
			if !solidNodeID.MatchString(id) || !solidContainerID.MatchString(target) {
				http.NotFound(w, r)
				return
			}
			servePage(w, r)
		})
	}
	mux.HandleFunc("GET /ui/nodes/{id}/upgrades/{generation}/{task}", func(w http.ResponseWriter, r *http.Request) {
		id, generation, task := r.PathValue("id"), r.PathValue("generation"), r.PathValue("task")
		if id == "local" || !solidNodeID.MatchString(id) || !solidGeneration.MatchString(generation) || !solidUpgradeID.MatchString(task) {
			http.NotFound(w, r)
			return
		}
		servePage(w, r)
	})
	mux.HandleFunc("GET /ui/nodes/{id}/operations/{operation}", func(w http.ResponseWriter, r *http.Request) {
		id, op := r.PathValue("id"), r.PathValue("operation")
		if !solidNodeID.MatchString(id) || !solidOperationID.MatchString(op) {
			http.NotFound(w, r)
			return
		}
		servePage(w, r)
	})
	serveResource := func(w http.ResponseWriter, r *http.Request, suffix string) {
		id, group, key := r.PathValue("id"), r.PathValue("group"), r.PathValue("key")
		if !solidNodeID.MatchString(id) || !solidResourceID.MatchString(key) {
			http.NotFound(w, r)
			return
		}
		switch group {
		case "images", "networks", "volumes":
			if suffix != "" {
				http.NotFound(w, r)
				return
			}
		case "compose":
			if suffix == "/create" && key != "new" {
				http.NotFound(w, r)
				return
			}
		default:
			http.NotFound(w, r)
			return
		}
		servePage(w, r)
	}
	mux.HandleFunc("GET /ui/nodes/{id}/{group}/{key}", func(w http.ResponseWriter, r *http.Request) {
		serveResource(w, r, "")
	})
	for _, suffix := range []string{"/edit", "/create", "/deployments"} {
		mux.HandleFunc("GET /ui/nodes/{id}/compose/{key}"+suffix, func(w http.ResponseWriter, r *http.Request) {
			r.SetPathValue("group", "compose")
			serveResource(w, r, suffix)
		})
	}
	mux.HandleFunc("GET /console-assets/", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/console-assets/")
		if !strings.HasPrefix(name, "assets/") || !fs.ValidPath(name) || path.Ext(name) == "" {
			http.NotFound(w, r)
			return
		}
		if info, err := fs.Stat(dir, name); err != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}
		consoleHeaders(w)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeFileFS(w, r, dir, name)
	})
}
