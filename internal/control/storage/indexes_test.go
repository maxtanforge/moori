package storage

import (
	"path/filepath"
	"testing"
)

func TestInitialSchemaContainsSecondaryIndexes(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "moori.db")
	s := openTestStore(t, path)
	defer s.Close()
	var count int
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_schema
 WHERE type='index' AND name IN ('deployments_target_position','node_operations_generation_time')`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected both secondary indexes, found %d", count)
	}
	if _, err := s.PageCIPipelineRuns(ctx, "unused-token", "app-production", "", 20); err == nil {
		t.Fatal("expected authentication failure, not a query error")
	}
}
