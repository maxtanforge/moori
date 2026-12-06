package storage

import (
	"context"
	"database/sql"
	"slices"
	"strings"
)

type BindingDecision struct {
	// Each hook needs an explicit keep or revoke choice.
	Hooks   map[string]string `json:"hooks"`
	Checked []string          `json:"checked"`
	Note    string            `json:"note"`
}

type BindingImpact struct {
	Hooks     []string `json:"hooks"`
	Uncertain []string `json:"uncertain"`
}

func (e *BindingImpact) Error() string {
	return "请核对结果未确认的任务，并选择如何处理原容器的独立 Webhook。"
}

func bindingIDs(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]string, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func reviewBindingImpact(ctx context.Context, tx *sql.Tx, actor string, old CIPipelineTarget, decision BindingDecision) error {
	if old.Kind != "container" {
		return nil
	}
	hooks, err := bindingIDs(ctx, tx, "SELECT id FROM container_webhooks WHERE agent=? AND generation=? AND name=? AND revoked=0 ORDER BY id", old.Node, old.Generation, old.Container)
	if err != nil {
		return err
	}
	uncertain, err := bindingIDs(ctx, tx, `SELECT q.id FROM node_operations q WHERE q.state='uncertain' AND (
        EXISTS(SELECT 1 FROM ci_container_deliveries d WHERE d.operation=q.id AND d.target=?)
        OR EXISTS(SELECT 1 FROM container_webhook_deliveries w JOIN container_webhooks h ON h.id=w.webhook WHERE w.operation=q.id AND h.agent=? AND h.generation=? AND h.name=?))
        AND NOT EXISTS(SELECT 1 FROM project_audit a WHERE a.subject=q.id AND a.action='ci_binding.operation_reviewed' AND a.project=?) ORDER BY q.id`, old.Target, old.Node, old.Generation, old.Container, old.Project)
	if err != nil {
		return err
	}
	impact := &BindingImpact{hooks, uncertain}
	note := strings.TrimSpace(decision.Note)
	if !slices.Equal(uncertain, decision.Checked) || len(uncertain) > 0 && (note == "" || len(note) > 2048) || len(hooks) != len(decision.Hooks) {
		return impact
	}
	for _, id := range hooks {
		switch decision.Hooks[id] {
		case "keep":
			err = addProjectAudit(ctx, tx, old.Project, "ci_binding.webhook_kept", actor, id, old.Target+" / "+old.Node+" / "+old.Container)
		case "revoke":
			err = revokeContainerWebhookTx(ctx, tx, actor, id)
		default:
			return impact
		}
		if err != nil {
			return err
		}
	}
	for _, id := range uncertain {
		if err := addProjectAudit(ctx, tx, old.Project, "ci_binding.operation_reviewed", actor, id, note); err != nil {
			return err
		}
	}
	return nil
}
