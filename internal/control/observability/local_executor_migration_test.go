package observability

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/maxtanforge/moori/internal/platform/sqlite"
)

func TestLocalExecutorObservabilityMigrationKeepsOldRemoteSeparate(t *testing.T) {
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "metrics.db")
	db, err := sqlite.Open(ctx, file, 0x4d4f4f4d, schema, incidentSchema, inventorySchema, historySchema, alertSchema, alertRecipientSchema, alertEventsIndexSchema)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	_, err = db.Exec("INSERT INTO host_contacts VALUES('@local',1,?),('local',3,?)", now.UnixMilli(), now.Add(-time.Minute).UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec("INSERT INTO alert_generations VALUES('@local',1),('local',3)")
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	health, err := s.Health(ctx, "local", 1, now)
	if err != nil || health.LastContact == nil || !health.LastContact.Equal(now) {
		t.Fatal(health, err)
	}
	var previous int64
	if err = s.db.QueryRow("SELECT generation FROM alert_generations WHERE agent='@retired-remote-local'").Scan(&previous); err != nil || previous != 3 {
		t.Fatal(previous, err)
	}
}
