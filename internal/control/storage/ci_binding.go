package storage

import (
	"context"
	"database/sql"
	"strings"
	"time"
)

type BindingBusyError struct{ Jobs []string }

func (e *BindingBusyError) Error() string {
	return "以下任务尚未结束：" + strings.Join(e.Jobs, "、")
}

func (s *Store) UpdateCIBinding(ctx context.Context, session string, before, next CIPipelineTarget, decision BindingDecision) (CIPipelineTarget, error) {
	return s.updateCIBinding(ctx, session, before, next, decision, false)
}

// ConfirmCIBindingRuntime applies an editor update after the operator checked
// the runtime identity. A recheck of the same binding can resolve CI receipts.
func (s *Store) ConfirmCIBindingRuntime(ctx context.Context, session string, before, next CIPipelineTarget, decision BindingDecision) (CIPipelineTarget, error) {
	return s.updateCIBinding(ctx, session, before, next, decision, true)
}

func (s *Store) updateCIBinding(ctx context.Context, session string, before, next CIPipelineTarget, decision BindingDecision, confirmRuntime bool) (CIPipelineTarget, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return before, err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, session)
	if err != nil {
		return before, err
	}
	item, err := updateCIBindingTx(ctx, tx, actor, before, next, decision, confirmRuntime)
	if err != nil {
		return before, err
	}
	return item, tx.Commit()
}
func updateCIBindingTx(ctx context.Context, tx *sql.Tx, actor string, before, next CIPipelineTarget, decision BindingDecision, confirmRuntime bool) (CIPipelineTarget, error) {
	next.InstanceID = before.InstanceID
	next.DeclarationSource = before.DeclarationSource
	next.Revision = before.Revision
	next.AssignmentMismatch = false
	next.AssignedNode = ""
	next.AssignedGeneration = 0
	if next.Project != before.Project || next.Target != before.Target || next.Kind != before.Kind {
		return before, ErrInvalid
	}
	if err := next.validate(); err != nil {
		return before, err
	}
	if confirmRuntime && (next.Kind != "container" || next.MigrationContainerID == "") {
		return before, ErrInvalid
	}
	var current CIPipelineTarget
	err := current.scan(tx.QueryRowContext(ctx, ciTargetSelect+" WHERE t.id=?", next.Target))
	if err != nil {
		return before, err
	}
	unchanged := current == next
	if unchanged && (!confirmRuntime || current != before) {
		return current, nil
	}
	if current != before {
		return before, ErrConflict
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return before, err
	}
	if next.Node != LocalExecutorID {
		var ok bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM agent_credentials c JOIN agent_certificates a ON a.agent=c.agent AND a.generation=c.generation AND a.fingerprint=c.token_hash WHERE c.agent=? AND c.generation=? AND c.revoked=0 AND c.expires_ms>?)`, next.Node, next.Generation, time.Now().UnixMilli()).Scan(&ok)
		if err != nil {
			return before, err
		}
		if !ok {
			return before, CITargetInputError("所选节点凭证已变更，请重新选择节点。")
		}
	}
	placementChanged := current.AssignmentMismatch || next.Node != current.Node || next.Generation != current.Generation
	bindingChanged := placementChanged || next.Container != current.Container || next.Repository != current.Repository || next.MigrationContainerID != current.MigrationContainerID
	if bindingChanged || confirmRuntime {
		if err := checkBindingWork(ctx, tx, current, actor, decision, !bindingChanged); err != nil {
			return before, err
		}
	}
	if unchanged {
		return current, nil
	}
	if placementChanged {
		if err = reassignTargetTx(ctx, tx, next.Project, next.Target, next.Node, next.Generation, actor); err != nil {
			return before, err
		}
	}
	if next.Kind == "container" {
		// Repairing assignment drift alone does not confirm the Docker name.
		moved := next.Node != current.Node || next.Generation != current.Generation || next.Container != current.Container
		if moved {
			for _, b := range []CIPipelineTarget{current, next} {
				if err := requireRenameNameAvailable(ctx, tx, b.Node, b.Generation, b.Container, current.Target); err != nil {
					return before, err
				}
			}
		}
		if err = validateBindingRegistry(ctx, tx, next.binding()); err != nil {
			return before, err
		}
		res, err := tx.ExecContext(ctx, `UPDATE OR IGNORE ci_container_targets SET rename_operation=CASE WHEN ? THEN NULL ELSE rename_operation END, agent=?,generation=?,name=?,repository=?,registry_id=?,migration_container_id=? WHERE target=?`, moved, next.Node, next.Generation, next.Container, next.Repository, next.RegistryID, next.MigrationContainerID, next.Target)
		if err = expectOne(res, err, ErrConflict); err != nil {
			return before, err
		}
	}
	if current.DeclarationSource != "" && (placementChanged || next.Container != current.Container || next.MigrationContainerID != "" && next.MigrationContainerID != current.MigrationContainerID) {
		// An ID previously observed on the old node cannot authorize replacing resources on the new placement.
		// A repair on the same placement preserves the original adoption declared in CI.
		if _, err = tx.ExecContext(ctx, `UPDATE ci_declarations SET container_id=?,
            adopted_id=CASE WHEN ? THEN ? ELSE adopted_id END WHERE target=?`,
			next.MigrationContainerID, placementChanged || next.Container != current.Container, next.MigrationContainerID, next.Target); err != nil {
			return before, err
		}
	}
	if err = addProjectAudit(ctx, tx, next.Project, "ci_target.updated", actor, next.Target, next.Node+" / "+next.Container+" / "+next.Repository); err != nil {
		return before, err
	}
	return next, nil
}

func checkBindingWork(ctx context.Context, tx *sql.Tx, current CIPipelineTarget, actor string, decision BindingDecision, runtimeOnly bool) error {
	if current.Node != "" {
		if err := retireExpiredNodeOperations(ctx, tx, current.Node, time.Now()); err != nil {
			return err
		}
	}
	jobs, err := bindingIDs(ctx, tx, `SELECT id FROM deployments WHERE target=? AND state NOT IN ('succeeded','canceled','failed','abandoned')
            UNION SELECT q.id FROM ci_container_deliveries d JOIN node_operations q ON d.operation=q.id WHERE d.target=? AND (q.state IN ('queued','running') OR q.restore_fenced=1)
            UNION SELECT q.id FROM container_webhooks h JOIN container_webhook_deliveries w ON w.webhook=h.id JOIN node_operations q ON q.id=w.operation WHERE h.agent=? AND h.generation=? AND h.name=? AND (q.state IN ('queued','running') OR q.restore_fenced=1) LIMIT 20`, current.Target, current.Target, current.Node, current.Generation, current.Container)
	if err != nil {
		return err
	}
	if len(jobs) > 0 {
		return &BindingBusyError{jobs}
	}
	return reviewBindingImpact(ctx, tx, actor, current, decision, runtimeOnly)
}
