package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/release"
)

var ErrVolumeGrantRequired = fmt.Errorf("%w: 请在节点的卷详情中授权该部署环境，再重新提交流水线", ErrAccessDenied)

func checkDeploymentVolumeGrants(needed, allowed map[string]string) error {
	if err := release.CheckVolumeGrants(needed, allowed); err != nil {
		return fmt.Errorf("%w: %v", ErrVolumeGrantRequired, err)
	}
	return nil
}

// Environment identity and grants come exclusively from the current placement.
func containerVolumeAuthority(ctx context.Context, tx *sql.Tx, node string, generation int64, req *nodeops.Request) error {
	if req.CIVolumeOwner == "" {
		req.CIVolumeGrants = nil
		if req.CIDeclaration {
			return ErrAccessDenied
		}
		return nil
	}
	var project, target string
	err := tx.QueryRowContext(ctx, `SELECT p.project,p.target FROM volume_grant_placements p
 JOIN ci_container_targets c ON c.target=p.target
 WHERE p.instance_id=? AND c.name=? AND p.agent=? AND p.generation=?`, req.CIVolumeOwner, req.Name, node, generation).Scan(&project, &target)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrAccessDenied
	}
	if err != nil {
		return err
	}
	req.CIVolumeGrants, err = effectiveVolumeGrants(ctx, tx, project, target, node, generation)
	return err
}

func releaseVolumeBinding(ctx context.Context, tx *sql.Tx, project string, b release.Binding, r release.Release) (release.Snapshot, error) {
	var node release.NodeIdentity
	if r.UsesExternalResources() {
		if err := tx.QueryRowContext(ctx, "SELECT agent,generation FROM target_assignments WHERE target=?", b.Target).Scan(&node.Agent, &node.Generation); err != nil {
			return release.Snapshot{}, err
		}
		if b.ExternalNode != nil && *b.ExternalNode != node {
			return release.Snapshot{}, ErrConflict
		}
		b.ExternalNode = &node
		grants, err := effectiveVolumeGrants(ctx, tx, project, b.Target, node.Agent, node.Generation)
		if err != nil {
			return release.Snapshot{}, err
		}
		b.VolumeGrants = grants
		needed, err := r.RequiredVolumeGrants()
		if err != nil {
			return release.Snapshot{}, err
		}
		if err := checkDeploymentVolumeGrants(needed, grants); err != nil {
			return release.Snapshot{}, err
		}
	}
	if err := tx.QueryRowContext(ctx, "SELECT instance_id FROM targets WHERE project=? AND id=?", project, b.Target).Scan(&b.VolumeOwner); err != nil {
		return release.Snapshot{}, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT k.volume_key FROM materialized_volume_keys k JOIN json_each(?,'$.volumes') v ON v.key=k.volume_key
 WHERE k.target=? AND coalesce(json_extract(v.value,'$.external'),0)=0 ORDER BY k.volume_key`, r.Compose(), b.Target)
	if err != nil {
		return release.Snapshot{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return release.Snapshot{}, err
		}
		b.ExistingVolumeKeys = append(b.ExistingVolumeKeys, key)
	}
	if err := rows.Err(); err != nil {
		return release.Snapshot{}, err
	}
	snapshot, err := r.Bind(b)
	if err != nil {
		return release.Snapshot{}, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	return snapshot, nil
}

func requireSnapshotVolumeGrants(ctx context.Context, tx *sql.Tx, project string, snapshot release.Snapshot) error {
	required, err := snapshot.RequiredVolumeGrants()
	if err != nil || len(required) == 0 {
		return err
	}
	node := snapshot.ExternalNode()
	effective, err := effectiveVolumeGrants(ctx, tx, project, snapshot.Target(), node.Agent, node.Generation)
	if err != nil {
		return err
	}
	if err := release.CheckVolumeGrants(required, effective); err != nil {
		return fmt.Errorf("%w: %v", ErrAccessDenied, err)
	}
	return nil
}
