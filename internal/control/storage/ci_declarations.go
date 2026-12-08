package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/release"
)

//go:embed ci_declarations.sql
var ciDeclarationSchema string

type CIPreviousBinding struct {
	Node       string `json:"node"`
	Generation int64  `json:"generation"`
	InstanceID string `json:"instance_id"`
}
type CIDeclaration struct {
	nodeops.ContainerReleaseConfig
	Repositories     []string               `json:"repositories,omitempty"`
	RebindFrom       *CIPreviousBinding     `json:"rebind_from,omitempty"`
	Project          string                 `json:"project"`
	Target           string                 `json:"target"`
	Node             string                 `json:"node"`
	Kind             string                 `json:"kind"`
	Source           string                 `json:"source"`
	RunNumber        int64                  `json:"run_number"`
	ExpectedRevision *int64                 `json:"expected_revision,omitempty"`
	RunURL           string                 `json:"run_url,omitempty"`
	Commit           string                 `json:"commit,omitempty"`
	Compose          string                 `json:"compose,omitempty"`
	Images           map[string]string      `json:"images,omitempty"`
	Container        string                 `json:"container,omitempty"`
	Repository       string                 `json:"repository,omitempty"`
	Image            string                 `json:"image,omitempty"`
	AdoptContainerID string                 `json:"adopt_container_id,omitempty"`
	Runtime          *nodeops.ContainerEdit `json:"runtime,omitempty"`
}

type CIDeclarationReceipt struct {
	ID         string `json:"id"`
	State      string `json:"state"`
	Revision   int64  `json:"revision"`
	StatusURL  string `json:"status_url"`
	ConsoleURL string `json:"console_url"`
}

type CIDeclarationConflict struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Revision  int64  `json:"revision,omitempty"`
	Operation string `json:"operation,omitempty"`
}

func (e *CIDeclarationConflict) Error() string { return e.Message }
func (e *CIDeclarationConflict) Unwrap() error { return ErrConflict }

var fullContainerID = regexp.MustCompile("^[a-f0-9]{64}$")
var commitSHA = regexp.MustCompile("^([a-fA-F0-9]{40}|[a-fA-F0-9]{64})$")

func requireUndeclaredTarget(ctx context.Context, tx *sql.Tx, target string) error {
	var declared bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM ci_declarations WHERE target=?)", target).Scan(&declared); err != nil {
		return err
	}
	if declared {
		return &CIDeclarationConflict{Code: "declaration_required", Message: "Submit a declaration for " + target}
	}
	return nil
}

func declarationHash(v any) string {
	data, _ := json.Marshal(v)
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}

func (d CIDeclaration) validate() error {
	if d.RunNumber < 1 || d.ExpectedRevision != nil && *d.ExpectedRevision < 0 || d.Source == "" || len(d.Source) > 512 || strings.TrimSpace(d.Source) != d.Source || strings.IndexFunc(d.Source, unicode.IsControl) >= 0 || d.Commit != "" && !commitSHA.MatchString(d.Commit) {
		return ErrInvalid
	}
	if d.RunURL != "" {
		u, err := url.Parse(d.RunURL)
		if err != nil || len(d.RunURL) > 2048 || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || u.RawQuery != "" || u.Fragment != "" {
			return ErrInvalid
		}
	}
	switch d.Kind {
	case "compose":
		if d.Compose == "" || d.Image != "" || d.Runtime != nil || d.AdoptContainerID != "" || !d.ContainerReleaseConfig.Empty() {
			return ErrInvalid
		}
	case "container":
		if !d.ContainerReleaseConfig.Empty() && d.ContainerReleaseConfig.Validate() != nil {
			return ErrInvalid
		}
		if len(d.Repositories) > 0 || d.Compose != "" || len(d.Images) > 0 || d.AdoptContainerID != "" && !fullContainerID.MatchString(d.AdoptContainerID) {
			return ErrInvalid
		}
	default:
		return ErrInvalid
	}
	return nil
}

func (s *Store) DeclareCI(ctx context.Context, token, key string, d CIDeclaration) (out CIDeclarationReceipt, err error) {
	if !webhookKey.MatchString(key) {
		return out, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	credential, generation, err := requireCINodeGrant(ctx, tx, token, d.Node)
	if err != nil {
		return out, err
	}
	if err = d.validate(); err != nil {
		return out, err
	}
	b := CIPipelineTarget{Project: d.Project, Target: d.Target, Kind: d.Kind, Node: d.Node, Generation: generation, Container: d.Container, Repository: d.Repository}
	if err = b.validate(); err != nil {
		return out, err
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return out, err
	}
	var previous, actor string
	out.ConsoleURL = "/settings/ci/apps/" + url.PathEscape(d.Project) + "/environments/" + url.PathEscape(d.Target)
	base := "/api/v1/deployments/"
	if d.Kind == "container" {
		base = "/api/v1/container-deployments/"
	}
	digest := declarationHash(d)
	err = tx.QueryRowContext(ctx, `SELECT operation,credential,body_hash,revision FROM ci_declaration_runs WHERE target=? AND delivery_key=? AND node=? AND generation=?`, d.Target, key, d.Node, generation).Scan(&out.ID, &actor, &previous, &out.Revision)
	if err == nil {
		if previous != digest || actor != credential {
			return out, &CIDeclarationConflict{Code: "delivery_key_used", Message: "Delivery key already used for target " + d.Target}
		}
		out.StatusURL = base + out.ID
		err = tx.QueryRowContext(ctx, `SELECT state FROM deployments WHERE id=? UNION ALL SELECT state FROM node_operations WHERE id=? LIMIT 1`, out.ID, out.ID).Scan(&out.State)
		return out, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	if err = bindDeclaredTarget(ctx, tx, token, credential, d, &b); err != nil {
		return out, err
	}

	// A previously accepted key on another placement still belongs to that run.
	var used bool
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM ci_declaration_runs WHERE target=? AND delivery_key=?)", d.Target, key).Scan(&used); err != nil {
		return out, err
	}
	if used {
		return out, &CIDeclarationConflict{Code: "delivery_key_used", Message: "Delivery key already used for target " + d.Target}
	}
	var ownerID, runtimeHash, lastID string
	var revision, lastRun int64
	var explicitRevision bool
	if err = tx.QueryRowContext(ctx, "SELECT container_id,runtime_hash,revision,run_number,last_operation,revision_required FROM ci_declarations WHERE target=?", d.Target).Scan(&ownerID, &runtimeHash, &revision, &lastRun, &lastID, &explicitRevision); err != nil {
		return out, err
	}
	if explicitRevision && d.ExpectedRevision == nil || d.ExpectedRevision != nil && *d.ExpectedRevision != revision || d.RunNumber <= lastRun {
		return out, &CIDeclarationConflict{Code: "stale_revision", Message: "Deployment revision or run number is stale for " + d.Target, Revision: revision, Operation: lastID}
	}
	if (d.Runtime != nil || ownerID == "") && declarationHash(d.Runtime) != runtimeHash {
		return out, &CIDeclarationConflict{Code: "runtime_changed", Message: "Declared runtime differs from the registered runtime for " + d.Target}
	}
	// Preserve only the source-bound environment when its first valid declaration
	// awaits a volume grant. Jobs, release artifacts and delivery keys are atomic.
	if _, err = tx.ExecContext(ctx, "SAVEPOINT declaration_submission"); err != nil {
		return out, err
	}
	if d.Kind == "compose" {
		out.ID, err = s.submitDeclaredCompose(ctx, tx, token, key, d)
	} else {
		out.ID, err = s.submitDeclaredContainer(ctx, tx, credential, key, d, b, ownerID, revision, lastID)
	}
	if err != nil {
		if revision == 0 && d.RebindFrom == nil && errors.Is(err, ErrVolumeGrantRequired) {
			if _, rollbackErr := tx.ExecContext(ctx, "ROLLBACK TO declaration_submission"); rollbackErr != nil {
				return out, rollbackErr
			}
			if commitErr := tx.Commit(); commitErr != nil {
				return out, commitErr
			}
		}
		return out, err
	}
	out.State = "queued"
	out.Revision = revision + 1
	out.StatusURL = base + out.ID
	if _, err = tx.ExecContext(ctx, `INSERT INTO ci_declaration_runs(operation,target,credential,delivery_key,body_hash,revision,run_url,commit_sha,node,generation) VALUES(?,?,?,?,?,?,?,?,?,?)`, out.ID, d.Target, credential, key, digest, out.Revision, d.RunURL, d.Commit, d.Node, generation); err != nil {
		return out, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE ci_declarations SET revision=?,revision_required=0,run_number=?,last_operation=? WHERE target=?`, out.Revision, d.RunNumber, out.ID, d.Target); err != nil {
		return out, err
	}
	return out, tx.Commit()
}

func bindDeclaredTarget(ctx context.Context, tx *sql.Tx, token, actor string, d CIDeclaration, b *CIPipelineTarget) error {
	var other bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM targets t LEFT JOIN ci_declarations c ON c.target=t.id WHERE t.project=? AND (c.source<>? OR (c.source IS NULL AND (t.id<>? OR ?=''))))`, d.Project, d.Source, d.Target, d.AdoptContainerID).Scan(&other)
	if err != nil {
		return err
	}
	if other {
		return &CIDeclarationConflict{Code: "project_exists", Message: "Application identifier " + d.Project + " is already in use. Change MOORI_PROJECT."}
	}
	var project, node, name, repo, adoption, source string
	var generation int64
	err = tx.QueryRowContext(ctx, `SELECT t.instance_id,t.project,coalesce(a.agent,''),coalesce(a.generation,0),coalesce(b.name,''),coalesce(b.repository,''),coalesce(b.registry_id,''),coalesce(b.migration_container_id,''),coalesce(c.source,'') FROM targets t LEFT JOIN target_assignments a ON a.target=t.id LEFT JOIN ci_container_targets b ON b.target=t.id LEFT JOIN ci_declarations c ON c.target=t.id WHERE t.id=?`, d.Target).Scan(&b.InstanceID, &project, &node, &generation, &name, &repo, &b.RegistryID, &adoption, &source)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if d.RebindFrom != nil {
			return ErrConflict
		}
		if d.AdoptContainerID != "" {
			return &CIDeclarationConflict{Code: "adoption_required", Message: "Register and approve the existing container's full ID before adoption."}
		}
		if err = createCITargetTx(ctx, tx, "ci:"+actor, b); err != nil {
			var conflict *CITargetCreateConflict
			if errors.As(err, &conflict) {
				return &CIDeclarationConflict{Code: conflict.Code, Message: "Resource already bound: " + d.Target + " " + d.Container}
			}
			return err
		}
	case err != nil:
		return err
	default:
		if old := d.RebindFrom; old != nil && (node != d.Node || generation != b.Generation) {
			if _, g, e := requireCINodeGrant(ctx, tx, token, old.Node); e != nil {
				return e
			} else if g != old.Generation {
				return ErrForbidden
			}
			if project != d.Project || source != d.Source || old.Node != node || old.Generation != generation || old.InstanceID != b.InstanceID || d.ExpectedRevision == nil || name != d.Container || repo != b.Repository || d.AdoptContainerID != "" {
				return ErrConflict
			}
			var before CIPipelineTarget
			if err = before.scan(tx.QueryRowContext(ctx, ciTargetSelect+" WHERE t.id=?", d.Target)); err != nil {
				return err
			}
			if before.Kind != d.Kind || before.Revision != *d.ExpectedRevision {
				return ErrConflict
			}
			next := before
			next.Node = b.Node
			next.Generation = b.Generation
			next.MigrationContainerID = ""
			if _, err = updateCIBindingTx(ctx, tx, "ci:"+actor, before, next, BindingDecision{}, false); err != nil {
				return err
			}
			return nil
		}
		if project != d.Project || node != d.Node || generation != b.Generation || name != d.Container || repo != b.Repository || (name == "") != (d.Kind == "compose") || source != "" && source != d.Source {
			return &CIDeclarationConflict{Code: "target_exists", Message: "Deployment identifier " + d.Target + " already has a different binding. Change MOORI_TARGET."}
		}
		if source != "" {
			return nil
		}
		if d.AdoptContainerID == "" || adoption != d.AdoptContainerID || d.Runtime != nil {
			return &CIDeclarationConflict{Code: "adoption_required", Message: "Administrator-approved adoption is required for " + d.Target}
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO ci_declarations(target,source,runtime_hash,container_id,adopted_id) VALUES(?,?,?,?,?)`, d.Target, d.Source, declarationHash(d.Runtime), d.AdoptContainerID, d.AdoptContainerID)
	return err
}

func (s *Store) submitDeclaredCompose(ctx context.Context, tx *sql.Tx, token, key string, d CIDeclaration) (string, error) {
	artifact, err := s.compilePublication(ctx, Publication{Compose: d.Compose, Images: d.Images})
	if err != nil {
		return "", err
	}
	if err = checkDeclaredComposeHosts(ctx, tx, d, artifact); err != nil {
		return "", err
	}
	version, bindings, err := targetSecrets(ctx, tx, d.Project, d.Target)
	if err != nil {
		return "", err
	}
	snapshot, err := releaseVolumeBinding(ctx, tx, d.Project, release.Binding{Target: d.Target, ConfigVersion: version, HealthTimeout: 2 * time.Minute, Secrets: bindings.Secrets, SecretServices: bindings.Services}, artifact)
	if err != nil {
		return "", err
	}
	var id string
	if err = tx.QueryRowContext(ctx, "SELECT lower(hex(randomblob(16)))").Scan(&id); err != nil {
		return "", err
	}
	a := Admission{ID: id, Project: d.Project, Target: d.Target, Release: "ci-" + id, Key: key, consoleArtifact: &artifact, targetConfigVersion: version}
	hash, err := credentialHash(token)
	if err != nil {
		return "", err
	}
	return admitSnapshotTx(ctx, tx, a, snapshot, &hash, "declaration:"+d.Target)
}

func (s *Store) submitDeclaredContainer(ctx context.Context, tx *sql.Tx, actor, key string, d CIDeclaration, b CIPipelineTarget, ownerID string, revision int64, lastID string) (string, error) {
	image, err := nodeops.ContainerReleaseImage(d.Image)
	if err != nil {
		return "", ErrInvalid
	}
	if image.Host != b.Repository {
		return "", ErrAccessDenied
	}
	if err = authorizeWebhookRegistry(ctx, tx, b.binding(), d.Image); err != nil {
		return "", err
	}
	if revision > 0 {
		var state string
		if err = tx.QueryRowContext(ctx, "SELECT state FROM node_operations WHERE id=?", lastID).Scan(&state); err != nil {
			return "", err
		}
		if state == "uncertain" {
			var reviewed bool
			if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM node_operation_reviews WHERE project=? AND operation=?)", b.Project, lastID).Scan(&reviewed); err != nil {
				return "", err
			}
			if !reviewed {
				return "", ErrTargetBusy
			}
		}
		if state == "queued" || state == "running" {
			return "", ErrTargetBusy
		}
	}
	if d.AdoptContainerID != "" {
		var original string
		if err := tx.QueryRowContext(ctx, "SELECT adopted_id FROM ci_declarations WHERE target=?", d.Target).Scan(&original); err != nil {
			return "", err
		}
		if d.AdoptContainerID != original {
			return "", ErrConflict
		}
	}
	if err = requireNodeCapability(ctx, tx, b.Node, b.Generation, nodecaps.CIDeclaration); err != nil {
		return "", err
	}
	var req nodeops.Request
	if ownerID != "" {
		req = b.binding().operation(d.Image)
		req.CIDeclaration = true
		req.Container = ownerID
		var baseline string
		if err := tx.QueryRowContext(ctx, "SELECT runtime_state FROM ci_declarations WHERE target=?", b.Target).Scan(&baseline); err != nil {
			return "", err
		}
		if err := json.Unmarshal([]byte(baseline), &req.CIRuntime); err != nil {
			return "", err
		}
		for field := range d.ContainerReleaseConfig.Fields() {
			delete(req.CIRuntime, field)
		}
		req.CIVolumeOwner = b.InstanceID
	} else {
		// A previous successful container with persistent storage cannot silently
		// bootstrap fresh empty volumes after a node rebind or container reset.
		var hadManagedVolumes bool
		if err := tx.QueryRowContext(ctx, "SELECT json_type(runtime_state,'$.volumes') IS NOT NULL FROM ci_declarations WHERE target=?", d.Target).Scan(&hadManagedVolumes); err != nil {
			return "", err
		}
		if hadManagedVolumes && d.Runtime != nil && d.Runtime.Volumes != nil && len(*d.Runtime.Volumes) > 0 {
			return "", &CIDeclarationConflict{Code: "volume_placement_changed", Message: "请先将原卷数据迁移至目标节点，再绑定已挂载该卷的容器。"}
		}
		req, err = nodeops.CIDeclaredCreate(b.Container, d.Image, b.RegistryID, d.Runtime)
		if err != nil {
			return "", fmt.Errorf("%w: %v", ErrInvalid, err)
		}
		req.CIVolumeOwner = b.InstanceID
	}
	if d.Runtime != nil && ownerID != "" {
		grants, err := effectiveVolumeGrants(ctx, tx, d.Project, d.Target, b.Node, b.Generation)
		if err != nil {
			return "", err
		}
		if err := checkDeploymentVolumeGrants(d.Runtime.RequiredVolumeGrants(), grants); err != nil {
			return "", err
		}
	}
	var expires int64
	if err := tx.QueryRowContext(ctx, "SELECT expires_ms FROM service_credentials WHERE id=?", actor).Scan(&expires); err != nil {
		return "", err
	}
	op, err := s.queueNodeOperationUntil(ctx, tx, "ci:"+actor, b.Node, b.Generation, req, time.Now(), time.UnixMilli(expires), &d.ContainerReleaseConfig)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO ci_container_deliveries(credential,delivery_key,target,image,operation) VALUES(?,?,?,?,?)`, actor, "declaration/"+key, b.Target, d.Image, op.ID)
	return op.ID, err
}

// Advance only bindings which still own the exact source of a confirmed replacement.
func updateReplacedContainerBinding(ctx context.Context, tx *sql.Tx, operation, agent string, generation int64, replacement *nodeops.Container) error {
	var source string
	if err := tx.QueryRowContext(ctx, `SELECT coalesce(CASE
        WHEN action='container.replace' THEN json_extract(request,'$.target')
        WHEN action='container.release' AND EXISTS(SELECT 1 FROM container_webhook_deliveries WHERE operation=q.id)
          AND json_extract(request,'$.name')=? THEN json_extract(request,'$.container')
        END,'') FROM node_operations q WHERE id=? AND NOT EXISTS (SELECT 1 FROM node_operation_reviews WHERE operation=q.id)`, strings.TrimPrefix(replacement.Name, "/"), operation).Scan(&source); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if !fullContainerID.MatchString(source) || !fullContainerID.MatchString(replacement.FullID) || source == replacement.FullID {
		return nil
	}
	name := strings.TrimPrefix(replacement.Name, "/")
	if name == "" {
		return nil
	}
	const binding = `SELECT b.target FROM ci_container_targets b
        JOIN target_assignments a ON a.target=b.target AND a.agent=b.agent AND a.generation=b.generation
        WHERE b.agent=? AND b.generation=? AND b.name=?`
	// Advance unpublished work in the same transaction as confirmed ownership.
	// The original fixed ID and an active binding both have to match.
	if _, err := tx.ExecContext(ctx, `UPDATE node_operations SET request=json_set(request,'$.container',?)
        WHERE agent=? AND generation=? AND state='queued' AND action='container.release'
        AND json_extract(request,'$.name')=? AND json_extract(request,'$.container')=?
        AND EXISTS(SELECT 1 FROM ci_container_targets b LEFT JOIN ci_declarations d ON d.target=b.target
          WHERE b.target IN (`+binding+`) AND (d.container_id=? OR b.migration_container_id=?))`,
		replacement.FullID, agent, generation, name, source, agent, generation, name, source, source); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE ci_declarations SET container_id=?
        WHERE container_id=? AND target IN (`+binding+`)`, replacement.FullID, source, agent, generation, name); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE ci_container_targets SET migration_container_id=?
        WHERE migration_container_id=? AND target IN (`+binding+`)`, replacement.FullID, source, agent, generation, name)
	return err
}

// An expired create can still report a confirmed result. Drop the private
// request while preserving the exact fields needed to validate that receipt.
func retireExpiredCIDeclaredCreates(ctx context.Context, tx *sql.Tx, agent string, ms int64) error {
	rows, err := tx.QueryContext(ctx, `SELECT id,request FROM node_operations
 WHERE agent=? AND state='running' AND expires_ms<=? AND action='container.create'
 AND json_extract(request,'$.ci_declaration')=1`, agent, ms)
	if err != nil {
		return err
	}
	defer rows.Close()
	requests := make(map[string][]byte)
	for rows.Next() {
		var id string
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return err
		}
		var req storedNodeOperation
		if err := json.Unmarshal(raw, &req); err != nil {
			return err
		}
		metadata := storedNodeOperation{
			Request:      nodeops.Request{Action: nodeops.ContainerCreate},
			ConfigFields: createRuntimeFields(req),
		}
		requests[id], err = json.Marshal(metadata)
		if err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for id, metadata := range requests {
		if _, err := tx.ExecContext(ctx, `UPDATE node_operations SET state='uncertain',request=?,error=? WHERE id=?`,
			string(metadata), nodeResultNotConfirmed, id); err != nil {
			return err
		}
	}
	return nil
}

func createRuntimeFields(req storedNodeOperation) map[string]string {
	fields := req.Edit.DeclaredRuntimeFields()
	for field := range req.ConfigFields {
		fields[field] = ""
	}
	return fields
}

func recordCIDeclaredContainer(ctx context.Context, tx *sql.Tx, id string, result *nodeops.Result) error {
	var target, name string
	var raw []byte
	var applies bool
	err := tx.QueryRowContext(ctx, `SELECT r.target,q.history_target,q.request,
        d.last_operation=q.id AND EXISTS(SELECT 1 FROM ci_container_targets b
          JOIN target_assignments a ON a.target=b.target AND a.agent=b.agent AND a.generation=b.generation
          WHERE b.target=r.target AND b.agent=r.node AND b.generation=r.generation AND b.name=q.history_target)
        AND NOT EXISTS(SELECT 1 FROM node_operation_reviews WHERE operation=q.id)
        FROM ci_declaration_runs r JOIN ci_declarations d ON d.target=r.target
        JOIN node_operations q ON q.id=r.operation WHERE r.operation=?`, id).Scan(&target, &name, &raw, &applies)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if result == nil || result.Container == nil || !fullContainerID.MatchString(result.Container.FullID) || strings.TrimPrefix(result.Container.Name, "/") != name {
		return ErrInvalid
	}
	// A reviewed or superseded receipt is still part of deployment history.
	// Only the active placement may update its container and runtime baseline.
	if !applies {
		return nil
	}
	var req storedNodeOperation
	if err = json.Unmarshal(raw, &req); err != nil {
		return err
	}
	if req.Action == nodeops.ContainerCreate || len(req.ConfigFields) > 0 {
		keys := req.ConfigFields
		if req.Action == nodeops.ContainerCreate {
			keys = createRuntimeFields(req)
		}
		if len(keys) != len(result.CIRuntime) {
			return ErrInvalid
		}
		for k := range keys {
			if !fullContainerID.MatchString(result.CIRuntime[k]) {
				return ErrInvalid
			}
		}
		baseline := result.CIRuntime
		if req.Action == nodeops.ContainerRelease {
			baseline = req.CIRuntime
			if baseline == nil {
				baseline = map[string]string{}
			}
			maps.Copy(baseline, result.CIRuntime)
		}
		data, _ := json.Marshal(baseline)
		if _, err = tx.ExecContext(ctx, "UPDATE ci_declarations SET runtime_state=? WHERE target=? AND last_operation=?", string(data), target, id); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE ci_declarations SET container_id=? WHERE target=? AND last_operation=?", result.Container.FullID, target, id)
	return err
}

func checkDeclaredComposeHosts(ctx context.Context, tx *sql.Tx, d CIDeclaration, artifact release.Release) error {
	// release.Compile serializes its validated, digest-pinned model as JSON.
	var manifest struct {
		Services map[string]struct {
			Image string `json:"image"`
		} `json:"services"`
	}
	if err := json.Unmarshal([]byte(artifact.Compose()), &manifest); err != nil {
		return err
	}
	used := []string{}
	for _, service := range manifest.Services {
		image, err := nodeops.ContainerReleaseImage(service.Image)
		if err != nil {
			return ErrInvalid
		}
		used = append(used, image.Host)
	}
	slices.Sort(used)
	used = slices.Compact(used)
	hosts := []string{}
	for _, entry := range d.Repositories {
		host, err := releaseRegistryHost(entry)
		if err != nil || host != entry {
			return ErrInvalid
		}
		hosts = append(hosts, host)
	}
	slices.Sort(hosts)
	hosts = slices.Compact(hosts)
	var raw string
	if err := tx.QueryRowContext(ctx, "SELECT registry_hosts FROM ci_declarations WHERE target=?", d.Target).Scan(&raw); err != nil {
		return err
	}
	if raw == "[]" {
		if len(hosts) == 0 {
			hosts = used
		}
		data, _ := json.Marshal(hosts)
		if _, err := tx.ExecContext(ctx, "UPDATE ci_declarations SET registry_hosts=? WHERE target=?", string(data), d.Target); err != nil {
			return err
		}
	} else {
		var registered []string
		if err := json.Unmarshal([]byte(raw), &registered); err != nil {
			return err
		}
		if len(hosts) > 0 && !slices.Equal(registered, hosts) {
			return &CIDeclarationConflict{Code: "repositories_changed", Message: "Declared registry hosts differ from the registered hosts for " + d.Target}
		}
		hosts = registered
	}
	for _, host := range used {
		if !slices.Contains(hosts, host) {
			return ErrAccessDenied
		}
	}
	return nil
}

func (s *Store) ciWaitingReason(node string, generation int64) string {
	if node == LocalExecutorID {
		return ""
	}
	s.agentSessionsMu.Lock()
	defer s.agentSessionsMu.Unlock()
	session := s.controlSessions[controlPeer{node, generation}]
	if session == nil || session.ctx.Err() != nil {
		return "node_offline"
	}
	return ""
}
