package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

type CIPipelineGrant struct {
	InstanceID   string `json:"instance_id,omitempty"`
	Project      string `json:"project"`
	Target       string `json:"target"`
	AllowPublish bool   `json:"allow_publish"`
}

type CIPipelineToken struct {
	ID         string            `json:"id"`
	ExpiresAt  time.Time         `json:"expires_at"`
	Revoked    bool              `json:"revoked"`
	NodeGrants []CINodeGrant     `json:"node_grants"`
	Grants     []CIPipelineGrant `json:"grants"`
}

type CIPipelineRun struct {
	Images       map[string]string `json:"images,omitempty"`
	RunURL       string            `json:"run_url,omitempty"`
	Commit       string            `json:"commit,omitempty"`
	Revision     int64             `json:"revision,omitempty"`
	Node         string            `json:"node,omitempty"`
	Container    string            `json:"container,omitempty"`
	Source       string            `json:"source"`
	Kind         string            `json:"kind"`
	Release      string            `json:"release,omitempty"`
	Digest       string            `json:"digest,omitempty"`
	ID           string            `json:"id"`
	State        nodeops.State     `json:"state"`
	Image        string            `json:"image"`
	Error        string            `json:"error,omitempty"`
	CreatedAt    time.Time         `json:"created_at"`
	CredentialID string            `json:"credential_id"`
}

func (s *Store) FindCIContainerTarget(ctx context.Context, session, node, name string, generation int64) (CIPipelineTarget, error) {
	var target CIPipelineTarget
	if node == "" || name == "" || generation <= 0 {
		return target, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return target, err
	}
	defer tx.Rollback()
	if _, err = platformActor(ctx, tx, session); err != nil {
		return target, err
	}
	err = target.scan(tx.QueryRowContext(ctx, ciTargetSelect+" WHERE b.agent=? AND b.generation=? AND b.name=?", node, generation, name))
	if err != nil {
		return target, err
	}
	return target, tx.Commit()
}

const ciTargetSelect = `SELECT t.instance_id,t.project,t.id,CASE WHEN b.target IS NULL THEN 'compose' ELSE 'container' END,
 coalesce(b.agent,a.agent,''),coalesce(b.generation,a.generation,0),coalesce(b.name,''),coalesce(b.repository,''),coalesce(b.registry_id,''),coalesce(b.migration_container_id,''),
 b.target IS NOT NULL AND (b.agent IS NOT a.agent OR b.generation IS NOT a.generation),
 coalesce(a.agent,''),coalesce(a.generation,0),coalesce(d.source,''),coalesce(d.revision,0)
 FROM targets t LEFT JOIN target_assignments a ON a.target=t.id LEFT JOIN ci_container_targets b ON b.target=t.id LEFT JOIN ci_declarations d ON d.target=t.id
`

func (b *CIPipelineTarget) scan(row interface{ Scan(...any) error }) error {
	err := row.Scan(&b.InstanceID, &b.Project, &b.Target, &b.Kind, &b.Node, &b.Generation, &b.Container, &b.Repository, &b.RegistryID, &b.MigrationContainerID, &b.AssignmentMismatch, &b.AssignedNode, &b.AssignedGeneration, &b.DeclarationSource, &b.Revision)
	if !b.AssignmentMismatch {
		b.AssignedNode = ""
		b.AssignedGeneration = 0
	}
	return err
}

func (s *Store) ListCIPipelineTargets(ctx context.Context, session, after string) (CatalogPage[CIPipelineTarget], error) {
	page := CatalogPage[CIPipelineTarget]{Items: []CIPipelineTarget{}}
	if after != "" && !webhookKey.MatchString(after) {
		return page, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if _, err = platformActor(ctx, tx, session); err != nil {
		return page, err
	}
	const limit = 50
	page.TotalPages, err = countPages(ctx, tx, limit, `FROM targets`)
	if err != nil {
		return page, err
	}
	rows, err := tx.QueryContext(ctx, ciTargetSelect+` WHERE t.id>? ORDER BY t.id LIMIT ?`, after, limit+1)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Items) == limit {
			page.Next = page.Items[limit-1].Target
			break
		}
		var b CIPipelineTarget
		if err = b.scan(rows); err != nil {
			return page, err
		}
		page.Items = append(page.Items, b)
	}
	if err = rows.Err(); err != nil {
		return page, err
	}
	return page, rows.Close()
}

func (s *Store) PageCIPipelineTokens(ctx context.Context, session, target, after string) (CatalogPage[CIPipelineToken], error) {
	page := CatalogPage[CIPipelineToken]{Items: []CIPipelineToken{}}
	if len(after) > 512 {
		return page, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if _, err = platformActor(ctx, tx, session); err != nil {
		return page, err
	}
	if target != "" {
		var exists int
		if err = tx.QueryRowContext(ctx, `SELECT 1 FROM targets WHERE id=?`, target).Scan(&exists); err != nil {
			return page, err
		}
	}
	const projection = `SELECT c.id,c.expires_ms,c.revoked,`
	const grants = `
 (SELECT json_group_array(json_object('instance_id',t.instance_id,'project',x.project,'target',x.target,'allow_publish',json(CASE WHEN x.can_publish THEN 'true' ELSE 'false' END)))
 FROM ci_credential_grants x JOIN targets t ON t.id=x.target WHERE x.credential=c.id),
 (SELECT json_group_array(json_object('node',g.agent,'generation',g.generation)) FROM ci_node_grants g WHERE g.credential=c.id)
`
	scope := " FROM service_credentials c WHERE c.deleted_ms IS NULL"
	var args []any
	if target != "" {
		scope = " FROM service_credentials c WHERE c.deleted_ms IS NULL AND EXISTS(SELECT 1 FROM ci_effective_grants g WHERE g.target=? AND g.credential=c.id AND (g.agent IS NOT NULL OR NOT EXISTS(SELECT 1 FROM ci_declarations d WHERE d.target=g.target)))"
		args = []any{target}
	}
	page.TotalPages, err = countPages(ctx, tx, 100, scope, args...)
	if err != nil {
		return page, err
	}
	rows, err := tx.QueryContext(ctx, projection+grants+scope+" AND c.id>? ORDER BY c.id LIMIT 101", append(args, after)...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Items) == 100 {
			page.Next = page.Items[99].ID
			break
		}
		var item CIPipelineToken
		var ms int64
		var grants, nodes string
		if err = rows.Scan(&item.ID, &ms, &item.Revoked, &grants, &nodes); err != nil {
			return page, err
		}
		if err = json.Unmarshal([]byte(grants), &item.Grants); err != nil {
			return page, err
		}
		if err = json.Unmarshal([]byte(nodes), &item.NodeGrants); err != nil {
			return page, err
		}
		item.ExpiresAt = time.UnixMilli(ms).UTC()
		page.Items = append(page.Items, item)
	}
	return page, rows.Err()
}

func (s *Store) IssueCIPipelineToken(ctx context.Context, session, id string, ttlHours int, grants ...CIPipelineGrant) (string, error) {
	return s.IssueCIPipelineTokenWithNodes(ctx, session, id, ttlHours, grants, nil)
}

func (s *Store) IssueCIPipelineTokenWithNodes(ctx context.Context, session, id string, ttlHours int, grants []CIPipelineGrant, nodes []CINodeGrant) (string, error) {
	if len(nodes) > 50 {
		return "", ErrInvalid
	}
	if !webhookKey.MatchString(id) || ttlHours < 1 || ttlHours > 3*365*24 || len(grants) > 50 {
		return "", ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, session)
	if err != nil {
		return "", err
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return "", err
	}
	token, err := createServiceToken(ctx, tx, id, time.Now().Add(time.Duration(ttlHours)*time.Hour))
	if err != nil {
		return "", err
	}
	if err = addProjectAudit(ctx, tx, "", "ci_credential.issued", actor, id, ""); err != nil {
		return "", err
	}
	for _, grant := range grants {
		if err = checkGrantInstance(ctx, tx, grant); err != nil {
			return "", err
		}
		if err = grantCITarget(ctx, tx, actor, id, grant); err != nil {
			return "", err
		}
	}
	for _, node := range nodes {
		if err = grantCINode(ctx, tx, actor, id, node); err != nil {
			return "", err
		}
	}
	return token, tx.Commit()
}

// Browser grants are tied to the environment that the administrator selected.
func checkGrantInstance(ctx context.Context, tx *sql.Tx, g CIPipelineGrant) error {
	if g.InstanceID == "" {
		return nil
	} // Trusted programmatic callers can address a target by name.
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM targets WHERE id=? AND project=? AND instance_id=?)", g.Target, g.Project, g.InstanceID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrConflict
	}
	return nil
}

func grantCITarget(ctx context.Context, tx *sql.Tx, actor, id string, g CIPipelineGrant) error {
	res, err := tx.ExecContext(ctx, `INSERT INTO ci_credential_grants(credential,project,target,can_publish)
 SELECT ?,t.project,t.id,? FROM targets t WHERE t.project=? AND t.id=?
 AND (NOT ? OR NOT EXISTS(SELECT 1 FROM ci_container_targets b WHERE b.target=t.id))
 ON CONFLICT DO NOTHING`, id, g.AllowPublish, g.Project, g.Target, g.AllowPublish)
	if err = expectOne(res, err, ErrInvalid); err != nil {
		return err
	}
	return addProjectAudit(ctx, tx, g.Project, "ci_credential.granted", actor, id, g.Target)
}

func (s *Store) SetCIGrant(ctx context.Context, session, id string, g CIPipelineGrant, remove bool) error {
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
	if err = checkGrantInstance(ctx, tx, g); err != nil {
		return err
	}
	var active bool
	if err = tx.QueryRowContext(ctx, "SELECT revoked=0 AND expires_ms>? FROM service_credentials WHERE id=?", time.Now().UnixMilli(), id).Scan(&active); err != nil {
		return err
	}
	if !active && !remove {
		return ErrConflict
	}
	res, err := tx.ExecContext(ctx, "DELETE FROM ci_credential_grants WHERE credential=? AND target=? AND project=?", id, g.Target, g.Project)
	if err != nil {
		return err
	}
	if remove {
		count, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			return tx.Commit()
		}
		if _, err = tx.ExecContext(ctx, `UPDATE node_operations SET state='failed',request=CASE WHEN action='container.create' THEN '{}' ELSE request END,error='Environment access was removed.' WHERE state='queued' AND id IN (SELECT operation FROM ci_container_deliveries WHERE credential=? AND target=?)`, id, g.Target); err != nil {
			return err
		}
		// Remove queued Compose work now so regranting cannot revive it.
		queued, err := bindingIDs(ctx, tx, "SELECT id FROM deployments WHERE state='queued' AND credential_id=? AND target=?", id, g.Target)
		if err != nil {
			return err
		}
		for _, job := range queued {
			if err = changeState(ctx, tx, job, "queued", "canceled"); err != nil {
				return err
			}
		}
		if err = addProjectAudit(ctx, tx, g.Project, "ci_credential.ungranted", actor, id, g.Target); err != nil {
			return err
		}
	} else {
		err = grantCITarget(ctx, tx, actor, id, g)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) RevokeCIPipelineToken(ctx context.Context, session, id string) error {
	if session == "" {
		return ErrForbidden
	}
	return s.revokeServiceCredential(ctx, session, id)
}

// DeleteCIPipelineToken removes the credential from management views and
// discards its authentication hash. Its ID remains reserved for run history.
func (s *Store) DeleteCIPipelineToken(ctx context.Context, session, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor, err := platformActor(ctx, tx, session)
	if err != nil {
		return err
	}
	var revoked, deleted bool
	if err = tx.QueryRowContext(ctx, `SELECT revoked,deleted_ms IS NOT NULL FROM service_credentials WHERE id=?`, id).Scan(&revoked, &deleted); err != nil {
		return err
	}
	if !revoked {
		return ErrState
	}
	if deleted {
		return tx.Commit()
	}
	if _, err = tx.ExecContext(ctx, `UPDATE service_credentials SET deleted_ms=?,token_hash=randomblob(32) WHERE id=?`, time.Now().UnixMilli(), id); err != nil {
		return err
	}
	if err = addProjectAudit(ctx, tx, "", "ci_credential.deleted", actor, id, ""); err != nil {
		return err
	}
	return tx.Commit()
}
