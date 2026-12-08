package storage

import "context"

// DeleteCITarget removes one deployment environment and its owned records.
// Tokens, project-wide releases and Docker resources have independent lifetimes.
func (s *Store) DeleteCITarget(ctx context.Context, session string, before CIPipelineTarget, decision BindingDecision) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, session)
	if err != nil {
		return err
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return err
	}
	var current CIPipelineTarget
	if err = current.scan(tx.QueryRowContext(ctx, ciTargetSelect+" WHERE t.id=? AND t.project=?", before.Target, before.Project)); err != nil {
		return err
	}
	if current != before {
		return ErrConflict
	}
	if err = checkBindingWork(ctx, tx, current, actor, decision, false); err != nil {
		return err
	}
	// Delete child rows before their owners. All statements use the unique target ID.
	const ownedDeployments = " IN (SELECT id FROM deployments WHERE target=?)"
	for _, statement := range []string{
		"DELETE FROM outbox WHERE deployment_id" + ownedDeployments,
		"DELETE FROM receipts WHERE execution_id IN (SELECT execution_id FROM deployments WHERE target=?)",
		"DELETE FROM deployment_audit WHERE deployment_id" + ownedDeployments,
		"DELETE FROM deployment_cancellations WHERE deployment_id" + ownedDeployments,
		"DELETE FROM snapshots WHERE deployment_id" + ownedDeployments,
		"DELETE FROM target_slots WHERE target=?",
		"DELETE FROM deployments WHERE target=?",
		"DELETE FROM node_operations WHERE id IN (SELECT operation FROM ci_container_deliveries WHERE target=?)",
		"DELETE FROM ci_container_targets WHERE target=?",
		"DELETE FROM ci_credential_grants WHERE target=?",
		"DELETE FROM target_releases WHERE target=?",
		"DELETE FROM target_templates WHERE target=?",
		"DELETE FROM active_target_secrets WHERE target=?",
		"DELETE FROM target_secret_configs WHERE target=?",
		"DELETE FROM target_secrets WHERE target=?",
		"DELETE FROM registry_bindings WHERE target=?",
		"DELETE FROM recovery_target_releases WHERE target=?",
		"DELETE FROM target_assignments WHERE target=?",
		"DELETE FROM targets WHERE id=?",
	} {
		if _, err = tx.ExecContext(ctx, statement, current.Target); err != nil {
			return err
		}
	}
	if err = addProjectAudit(ctx, tx, current.Project, "ci_target.deleted", actor, current.Target, current.Kind); err != nil {
		return err
	}
	return tx.Commit()
}
