package storage

import (
	"context"
	"errors"
	"strings"
	"time"
)

type BindingBusyError struct{ Jobs []string }

func (e *BindingBusyError) Error() string {
	return "以下任务尚未结束：" + strings.Join(e.Jobs, "、")
}

func (s *Store) UpdateCIBinding(ctx context.Context, session string, before, next CIPipelineTarget) (CIPipelineTarget, error) {
	if next.Project != before.Project || next.Target != before.Target || next.Kind != before.Kind {
		return before, ErrInvalid
	}
	if err := next.validate(); err != nil {
		return before, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return before, err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, session)
	if err != nil {
		return before, err
	}
	var current CIPipelineTarget
	err = tx.QueryRowContext(ctx, ciTargetSelect+" WHERE t.id=?", next.Target).Scan(&current.Project, &current.Target, &current.Kind, &current.Node, &current.Generation, &current.Container, &current.Repository, &current.RegistryID)
	if err != nil {
		return before, err
	}
	if current == next {
		return next, nil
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
	placementChanged := next.Node != current.Node || next.Generation != current.Generation
	if placementChanged || next.Container != current.Container || next.Repository != current.Repository {
		if current.Node != "" {
			if err = retireExpiredNodeOperations(ctx, tx, current.Node, time.Now()); err != nil {
				return before, err
			}
		}
		rows, err := tx.QueryContext(ctx, `SELECT id FROM deployments WHERE target=? AND state NOT IN ('succeeded','canceled','failed','abandoned')
            UNION SELECT q.id FROM ci_container_deliveries d JOIN node_operations q ON d.operation=q.id WHERE d.target=? AND (q.state IN ('queued','running') OR q.restore_fenced=1) LIMIT 20`, next.Target, next.Target)
		if err != nil {
			return before, err
		}
		var jobs []string
		for rows.Next() {
			var id string
			if err = rows.Scan(&id); err != nil {
				rows.Close()
				return before, err
			}
			jobs = append(jobs, id)
		}
		if err = errors.Join(rows.Err(), rows.Close()); err != nil {
			return before, err
		}
		if len(jobs) > 0 {
			return before, &BindingBusyError{jobs}
		}
	}
	if placementChanged {
		if err = reassignTargetTx(ctx, tx, next.Project, next.Target, next.Node, next.Generation, actor); err != nil {
			return before, err
		}
	}
	if next.Kind == "container" {
		if err = authorizeWebhookRegistry(ctx, tx, next.binding(), next.probeImage()); err != nil {
			return before, err
		}
		res, err := tx.ExecContext(ctx, `UPDATE OR IGNORE ci_container_targets SET agent=?,generation=?,name=?,repository=?,registry_id=? WHERE target=?`, next.Node, next.Generation, next.Container, next.Repository, next.RegistryID, next.Target)
		if err = expectOne(res, err, ErrConflict); err != nil {
			return before, err
		}
	}
	if err = addProjectAudit(ctx, tx, next.Project, "ci_target.updated", actor, next.Target, next.Node+" / "+next.Container+" / "+next.Repository); err != nil {
		return before, err
	}
	return next, tx.Commit()
}
