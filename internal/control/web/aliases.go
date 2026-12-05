package web

import (
	"net/http"
	"net/url"
	"strings"
)

// Old bookmarks redirect to the current workspace. API, Agent, and webhook
// namespaces continue to be handled by their own mux registrations.
func mountConsoleAliases(mux *http.ServeMux) {
	mux.HandleFunc("GET /ui/{rest...}", func(w http.ResponseWriter, r *http.Request) {
		next := strings.TrimPrefix(r.URL.EscapedPath(), "/ui")
		switch strings.SplitN(strings.TrimPrefix(next, "/"), "/", 2)[0] {
		case "nodes", "pipelines", "projects", "account", "audit", "users", "alerts", "registries", "webhooks", "templates":
			redirectConsole(w, r, next, nil)
		default:
			http.NotFound(w, r)
		}
	})

	for old, next := range map[string]string{
		"/console": "/projects", "/environments": "/nodes",
		"/monitoring": "/nodes", "/settings": "/registries", "/management": "/registries",
		"/settings/registries": "/registries", "/settings/users": "/users",
		"/settings/audit": "/audit", "/settings/alerts": "/alerts",
		"/settings/webhooks": "/webhooks", "/settings/webhooks/new": "/webhooks/new",
		"/settings/ci": "/pipelines", "/settings/ci-tokens": "/pipelines/tokens",
		"/settings/ci/new": "/pipelines/new", "/settings/ci/workflow": "/pipelines/workflow",
		"/settings/compose-templates": "/templates", "/settings/compose-templates/new": "/templates/new",
	} {
		mux.HandleFunc("GET "+old, func(w http.ResponseWriter, r *http.Request) {
			redirectConsole(w, r, next, nil)
		})
	}
	mux.HandleFunc("GET /node/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !solidNodeID.MatchString(r.PathValue("id")) {
			http.NotFound(w, r)
			return
		}
		redirectConsole(w, r, "/nodes/"+r.PathValue("id")+"/overview", nil)
	})
	mux.HandleFunc("GET /node/{id}/{route...}", func(w http.ResponseWriter, r *http.Request) {
		id, route := r.PathValue("id"), r.PathValue("route")
		if !solidNodeID.MatchString(id) {
			http.NotFound(w, r)
			return
		}
		parts := strings.Split(route, "/")
		query := url.Values{}
		if len(parts) == 3 {
			switch {
			case parts[0] == "containers" && parts[2] == "config":
				parts = parts[:2]
			case parts[0] == "containers" && parts[2] == "edit":
				parts[2] = "specs"
			case parts[0] == "compose" && parts[2] == "redeploy":
				parts[2] = "edit"
			case parts[0] == "upgrade-preview" && solidGeneration.MatchString(parts[1]) && solidContainerID.MatchString(parts[2]):
				query.Set("generation", parts[1])
				query.Set("container", parts[2])
				parts = []string{"upgrades"}
			}
		}
		for _, part := range parts {
			if !solidResourceID.MatchString(part) {
				http.NotFound(w, r)
				return
			}
		}
		redirectConsole(w, r, "/nodes/"+id+"/"+strings.Join(parts, "/"), query)
	})
	for _, mode := range []string{"edit", "redeploy"} {
		mux.HandleFunc("GET /deployment/{project}/{deployment}/"+mode, func(w http.ResponseWriter, r *http.Request) {
			project, deployment := r.PathValue("project"), r.PathValue("deployment")
			if !solidEnvironmentID.MatchString(project) || !solidEnvironmentID.MatchString(deployment) {
				http.NotFound(w, r)
				return
			}
			redirectConsole(w, r, "/projects/"+project+"/deployments/"+deployment+"/"+mode, nil)
		})
	}
	for _, suffix := range []string{"", "/edit"} {
		mux.HandleFunc("GET /settings/ci/apps/{project}/environments/{target}"+suffix, func(w http.ResponseWriter, r *http.Request) {
			project, target := r.PathValue("project"), r.PathValue("target")
			if !solidEnvironmentID.MatchString(project) || !solidEnvironmentID.MatchString(target) {
				http.NotFound(w, r)
				return
			}
			redirectConsole(w, r, "/pipelines/environments/"+project+"/"+target+suffix, nil)
		})
	}
	for _, prefix := range []string{"/settings/ci/apps/{project}", "/settings/ci/apps/{project}/new"} {
		mux.HandleFunc("GET "+prefix, func(w http.ResponseWriter, r *http.Request) {
			project := r.PathValue("project")
			if !solidEnvironmentID.MatchString(project) {
				http.NotFound(w, r)
				return
			}
			next := "/pipelines"
			if strings.HasSuffix(prefix, "/new") {
				next += "/new"
			}
			if project == "~." || project == "~.." {
				project = project[1:]
			}
			redirectConsole(w, r, next, url.Values{"project": {project}})
		})
	}
	mux.HandleFunc("GET /settings/ci/containers/{id}/{generation}/{container}", func(w http.ResponseWriter, r *http.Request) {
		id, generation, container := r.PathValue("id"), r.PathValue("generation"), r.PathValue("container")
		if !solidNodeID.MatchString(id) || !solidGeneration.MatchString(generation) || !solidContainerID.MatchString(container) {
			http.NotFound(w, r)
			return
		}
		redirectConsole(w, r, "/pipelines/new", url.Values{"node": {id}, "generation": {generation}, "container": {container}})
	})
	for _, tail := range []string{"new", "{version}/deploy", "{version}/deploy-adopted"} {
		mux.HandleFunc("GET /settings/compose-templates/{template}/versions/"+tail, func(w http.ResponseWriter, r *http.Request) {
			id, version := r.PathValue("template"), r.PathValue("version")
			if !solidTemplateID.MatchString(id) || (tail != "new" && !solidGeneration.MatchString(version)) {
				http.NotFound(w, r)
				return
			}
			next := "/templates/" + id + "/versions/"
			if tail == "new" {
				next += "new"
			} else {
				next += version + "/deploy"
			}
			redirectConsole(w, r, next, nil)
		})
	}
}

func redirectConsole(w http.ResponseWriter, r *http.Request, next string, params url.Values) {
	query := r.URL.Query()
	for key, values := range params {
		query[key] = values
	}
	if len(query) != 0 {
		next += "?" + query.Encode()
	}
	consoleHeaders(w)
	http.Redirect(w, r, next, http.StatusTemporaryRedirect)
}
