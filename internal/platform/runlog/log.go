// Package runlog configures process logs for Moori's long-running services.
package runlog

import (
	"log/slog"

	"github.com/maxtanforge/go-frame/telemetry/logger"
	"github.com/maxtanforge/moori/internal/version"
)

// Start is called only by service entry points. CLI output retains its own format.
func Start(service string) func() {
	log := logger.New(logger.Options{Format: "json", Level: "info"}).With("service", service, "version", version.Version)
	slog.SetDefault(log)
	log.Info("service starting")
	return func() { log.Info("service stopped") }
}
