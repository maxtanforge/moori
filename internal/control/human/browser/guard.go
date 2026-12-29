package browser

import (
	"net/http"
	"strings"
)

const CookieName = "__Host-moori-session"

var browserProtection http.CrossOriginProtection

func Guard(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if err := browserProtection.Check(r); err != nil {
			WriteErrorEnvelope(w, http.StatusForbidden, "csrf_denied", "跨站请求已拒绝，请从当前控制台地址操作。")
			return
		}
		next(w, r)
	}
}

func sessionCookieName(r *http.Request) string {
	// A TLS-terminating proxy can forward plain HTTP. After the CSRF check,
	// the browser's HTTPS Origin selects the same cookie for every write method.
	if r.TLS != nil || strings.HasPrefix(r.Header.Get("Origin"), "https://") {
		return CookieName
	}
	// Browsers omit Origin on same-origin reads and send this cookie over HTTPS.
	if _, err := r.Cookie(CookieName); err == nil {
		return CookieName
	}
	return "moori-session"
}

func Session(r *http.Request) string {
	c, err := r.Cookie(sessionCookieName(r))
	if err != nil {
		return ""
	}
	return c.Value
}

func SetSession(w http.ResponseWriter, r *http.Request, token string, age int) {
	name := sessionCookieName(r)
	http.SetCookie(w, &http.Cookie{Name: name, Value: token, Path: "/", Secure: name == CookieName, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: age})
}

// AllowUpgrade checks a WebSocket handshake as a write because it can open a shell.
func AllowUpgrade(r *http.Request) bool {
	check := *r
	check.Method = http.MethodPost
	return browserProtection.Check(&check) == nil
}
