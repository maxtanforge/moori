// Package web serves the control plane's embedded browser client.
package web

import (
	"crypto/sha256"
	"embed"
	"fmt"
	"io/fs"
	"net/http"
)

//go:embed moori-declare.sh favicon.ico
var publicAssets embed.FS

func Mount(mux *http.ServeMux) {
	mountSolid(mux, true)
	mountConsoleAliases(mux)
	mountPublicAssets(mux)
}

func mountPublicAssets(mux *http.ServeMux) {
	for name, contentType := range map[string]string{
		"favicon.ico":      "image/x-icon",
		"moori-declare.sh": "text/x-shellscript; charset=utf-8",
	} {
		data, err := fs.ReadFile(publicAssets, name)
		if err != nil {
			panic(err)
		}
		etag := fmt.Sprintf(`"%x"`, sha256.Sum256(data))
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, r *http.Request) {
			consoleHeaders(w)
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("Content-Type", contentType)
			w.Header().Set("ETag", etag)
			http.ServeFileFS(w, r, publicAssets, name)
		})
	}
}

func consoleHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
}
