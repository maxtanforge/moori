package ledger

import "context"

// UpgradeIdle includes accepted and uncertain executions and every unacknowledged
// receipt in the same SQLite read snapshot.
func (l *Ledger) UpgradeIdle(ctx context.Context) (bool, error) {
	var idle bool
	err := l.db.QueryRowContext(ctx, `SELECT NOT EXISTS (SELECT 1 FROM executions WHERE state NOT IN ('succeeded','failed','canceled','abandoned')) AND NOT EXISTS(SELECT 1 FROM execution_events WHERE acknowledged=0) AND NOT EXISTS(SELECT 1 FROM node_operation_receipts)`).Scan(&idle)
	return idle, err
}
