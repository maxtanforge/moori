package agentwire

import (
	"net/url"
	"strconv"
	"strings"
	"unicode"
)

// UpgradeWorkflowURL returns the operator-supplied navigation URL when the
// installation is managed externally. It never carries CI authentication.
func UpgradeWorkflowURL(installMode, raw string) string {
	if installMode != "external-compose" || raw == "" || len(raw) > 2048 || strings.ContainsAny(raw, "\\?#") || strings.IndexFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
		return ""
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return ""
		}
	}
	return raw
}
