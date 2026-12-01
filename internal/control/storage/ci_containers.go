package storage

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/maxtanforge/moori/internal/core/nodecaps"
	"github.com/maxtanforge/moori/internal/core/nodeops"
	"github.com/maxtanforge/moori/internal/core/registry"
)

// The receipt ties a CI operation to a live token and the original placement.
// Other node operations keep their existing platform administrator check.
const nodeOperationPrincipalAllowed = `((substr(q.actor,1,3)<>'ci:' AND EXISTS(SELECT 1 FROM platform_admins WHERE user_id=q.actor))
 OR (q.action='container.release' AND EXISTS (
 SELECT 1 FROM ci_container_deliveries d JOIN service_credentials c ON c.id=d.credential
 JOIN ci_container_targets b ON b.target=d.target JOIN targets t ON t.id=b.target
 JOIN target_assignments a ON a.target=t.id
 JOIN ci_credential_grants g ON g.credential=c.id AND g.project=t.project AND g.target=t.id
 WHERE d.operation=q.id AND q.actor='ci:'||c.id
 AND c.revoked=0 AND c.expires_ms>?
 AND a.agent=b.agent AND a.generation=b.generation AND q.agent=b.agent AND q.generation=b.generation)))`

type CIPipelineTarget struct {
	InstanceID string `json:"instance_id"`
	// Drift fields describe an older partial assignment, only when it differs.
	AssignmentMismatch   bool   `json:"assignment_mismatch,omitempty"`
	AssignedNode         string `json:"assigned_node,omitempty"`
	AssignedGeneration   int64  `json:"assigned_generation,omitempty"`
	Project              string `json:"project"`
	Target               string `json:"target"`
	Kind                 string `json:"kind"`
	Node                 string `json:"node"`
	Generation           int64  `json:"generation"`
	Container            string `json:"container,omitempty"`
	Repository           string `json:"repository,omitempty"`
	RegistryID           string `json:"registry_id,omitempty"`
	MigrationContainerID string `json:"migration_container_id,omitempty"`
}

func (s *Store) RegisterContainerTarget(ctx context.Context, project, target, agent string, generation int64, name, repository, registryID string) error {
	b := CIPipelineTarget{Project: project, Target: target, Node: agent, Generation: generation, Container: name, Repository: repository, RegistryID: registryID}
	return s.createPipelineTarget(ctx, "", &b)
}

func (s *Store) CreateCIPipelineTarget(ctx context.Context, session string, b CIPipelineTarget) (CIPipelineTarget, error) {
	if session == "" {
		return CIPipelineTarget{}, ErrForbidden
	}
	err := s.createPipelineTarget(ctx, session, &b)
	return b, err
}

type CITargetInputError string

func (e CITargetInputError) Error() string { return string(e) }
func (e CITargetInputError) Unwrap() error { return ErrInvalid }

// CITargetCreateConflict identifies the resource that prevents a new binding.
type CITargetCreateConflict struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Project string `json:"project,omitempty"`
	Target  string `json:"target,omitempty"`
}

func (e *CITargetCreateConflict) Error() string { return e.Message }
func (e *CITargetCreateConflict) Unwrap() error { return ErrConflict }

func (s *Store) createPipelineTarget(ctx context.Context, session string, b *CIPipelineTarget) error {
	if err := b.validate(); err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor := "local"
	if session != "" {
		actor, err = platformActor(ctx, tx, session)
		if err != nil {
			return err
		}
	}
	if err = requireRecoveryComplete(ctx, tx); err != nil {
		return err
	}
	err = tx.QueryRowContext(ctx, `INSERT INTO targets(id,project) SELECT ?,? WHERE EXISTS(SELECT 1 FROM agent_certificates WHERE agent=? AND generation=?) ON CONFLICT(id) DO NOTHING RETURNING instance_id`, b.Target, b.Project, b.Node, b.Generation).Scan(&b.InstanceID)
	if errors.Is(err, sql.ErrNoRows) {
		var project string
		err = tx.QueryRowContext(ctx, "SELECT project FROM targets WHERE id=?", b.Target).Scan(&project)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			return &CITargetCreateConflict{Code: "node_changed", Message: "所选节点当前没有匹配的注册记录，请重新读取节点并确认已完成注册。"}
		case err != nil:
			return err
		default:
			return &CITargetCreateConflict{Code: "target_exists", Project: project, Target: b.Target, Message: "部署环境标识 " + b.Target + " 已被应用 " + project + " 使用。请打开已有环境或更换标识。"}
		}
	}
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO target_assignments(target,agent,generation) VALUES(?,?,?)`, b.Target, b.Node, b.Generation); err != nil {
		return err
	}
	if b.Kind == "container" {
		if err := authorizeWebhookRegistry(ctx, tx, b.binding(), b.probeImage()); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO ci_container_targets(target,agent,generation,name,repository,registry_id,migration_container_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(agent,generation,name) DO NOTHING`, b.Target, b.Node, b.Generation, b.Container, b.Repository, b.RegistryID, b.MigrationContainerID)
		err = expectOne(res, err, ErrConflict)
		if errors.Is(err, ErrConflict) {
			var project, target string
			if err := tx.QueryRowContext(ctx, `SELECT t.project,t.id FROM ci_container_targets c JOIN targets t ON t.id=c.target WHERE c.agent=? AND c.generation=? AND c.name=?`, b.Node, b.Generation, b.Container).Scan(&project, &target); err != nil {
				return err
			}
			return &CITargetCreateConflict{Code: "container_bound", Project: project, Target: target, Message: "此节点的容器 " + b.Container + " 已绑定到 " + project + " / " + target + "。请打开已有环境或选择其他容器。"}
		}
		if err != nil {
			return err
		}
	}
	if err = addProjectAudit(ctx, tx, b.Project, "ci_target.created", actor, b.Target, b.Node+" / "+b.Container); err != nil {
		return err
	}
	return tx.Commit()
}

func (b CIPipelineTarget) probeImage() string {
	return b.Repository + "@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
func (b *CIPipelineTarget) validate() error {
	if b.Kind == "" {
		b.Kind = "container"
	}
	if b.Kind != "container" && b.Kind != "compose" {
		return CITargetInputError("请选择独立容器或 Compose 部署方式。")
	}
	if !webhookKey.MatchString(b.Project) {
		return CITargetInputError("应用标识须为 1 至 128 位，可使用英文字母、数字、点、下划线、冒号和短横线。")
	}
	if !webhookKey.MatchString(b.Target) {
		return CITargetInputError("部署环境标识须为 1 至 128 位，可使用英文字母、数字、点、下划线、冒号和短横线。")
	}
	if b.Node == "" || len(b.Node) > 128 || b.Generation <= 0 {
		return CITargetInputError("请重新选择执行节点，再保存部署环境。")
	}

	if b.Kind == "container" {
		image, err := registry.ParseImage(b.Repository)
		if err != nil || strings.HasPrefix(b.Repository, "sha256:") {
			return CITargetInputError("镜像仓库需要填写镜像名称，例如 nginx:latest 或 ghcr.io/team/app。")
		}
		if image.Host == "docker.io" && !strings.Contains(image.Repository, "/") {
			image.Repository = "library/" + image.Repository
		}
		b.Repository = image.Host + "/" + image.Repository
		if !nodeops.ContainerRepository(b.Repository) {
			return CITargetInputError("镜像仓库路径无效或过长，请检查仓库地址和镜像名称。")
		}
		probe := b.probeImage()
		op := b.binding().operation(probe)
		op.RegistryID = ""
		if op.Validate() != nil {
			return CITargetInputError("容器名称须以英文字母或数字开头，最多 128 位，可包含点、下划线和短横线。")
		}
		op.Container = b.MigrationContainerID
		if op.Validate() != nil {
			return CITargetInputError("请从节点快照重新选择需要迁移的容器。")
		}
		if b.binding().operation(probe).Validate() != nil {
			return CITargetInputError("共享仓库凭证标识无效，请重新选择凭证。")
		}
	} else if b.Container != "" || b.Repository != "" || b.RegistryID != "" || b.MigrationContainerID != "" {
		return CITargetInputError("Compose 部署环境不能绑定单个容器、镜像仓库或仓库凭证。")
	}
	return nil
}

func (b CIPipelineTarget) binding() ContainerWebhookBinding {
	return ContainerWebhookBinding{Node: b.Node, Generation: b.Generation, Container: b.Container, Repository: b.Repository, RegistryID: b.RegistryID}
}

func (s *Store) QueueCIContainerDeployment(ctx context.Context, token, project, target, key, image string, now time.Time) (nodeops.Operation, error) {
	var op nodeops.Operation
	parsed, err := nodeops.ContainerReleaseImage(image)
	if err != nil || !webhookKey.MatchString(key) {
		return op, ErrInvalid
	}
	hash, err := credentialHash(token)
	if err != nil {
		return op, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return op, err
	}
	defer tx.Rollback()
	credential, err := findCredential(ctx, tx, hash, project, target)
	if err != nil {
		return op, err
	}
	b := CIPipelineTarget{Project: project, Target: target}
	var placementOK bool
	err = tx.QueryRowContext(ctx, `SELECT b.agent,b.generation,b.name,b.repository,b.registry_id,b.migration_container_id,
 EXISTS(SELECT 1 FROM target_assignments a WHERE a.target=b.target AND a.agent=b.agent AND a.generation=b.generation)
 FROM ci_container_targets b JOIN targets t ON t.id=b.target WHERE b.target=?`, target).
		Scan(&b.Node, &b.Generation, &b.Container, &b.Repository, &b.RegistryID, &b.MigrationContainerID, &placementOK)
	if err != nil {
		return op, err
	}

	if err = retireExpiredNodeOperations(ctx, tx, b.Node, now); err != nil {
		return op, err
	}
	var previous string
	err = tx.QueryRowContext(ctx, `SELECT q.id,q.agent,q.generation,q.action,q.state,q.error,d.image
 FROM ci_container_deliveries d JOIN node_operations q ON q.id=d.operation WHERE d.credential=? AND d.target=? AND d.delivery_key=?`, credential, target, key).
		Scan(&op.ID, &op.Agent, &op.Generation, &op.Action, &op.State, &op.Error, &previous)
	if err == nil {
		if previous != image {
			return nodeops.Operation{}, ErrConflict
		}
		return op, tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return op, err
	}
	if parsed.Host+"/"+parsed.Repository != b.Repository {
		return op, ErrAccessDenied
	}
	if !placementOK {
		return op, ErrConflict
	}
	binding := b.binding()
	if err = authorizeWebhookRegistry(ctx, tx, binding, image); err != nil {
		return op, err
	}
	command := binding.operation(image)
	command.Container = b.MigrationContainerID
	if command.Container != "" {
		if err = requireNodeCapability(ctx, tx, b.Node, b.Generation, nodecaps.RepositoryMigration); err != nil {
			return op, err
		}
	}
	op, err = s.queueNodeOperation(ctx, tx, "ci:"+credential, b.Node, b.Generation, command, now)
	if err != nil {
		return op, err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO ci_container_deliveries(credential,delivery_key,target,image,operation) VALUES(?,?,?,?,?)`, credential, key, target, image, op.ID); err != nil {
		return op, err
	}
	return op, tx.Commit()
}

func (s *Store) ReadCIContainerDeployment(ctx context.Context, token, id string, now time.Time) (nodeops.Operation, error) {
	var op nodeops.Operation
	hash, err := credentialHash(token)
	if err != nil {
		return op, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return op, err
	}
	defer tx.Rollback()
	var credential string
	err = tx.QueryRowContext(ctx, `SELECT id FROM service_credentials WHERE token_hash=? AND revoked=0 AND expires_ms>?`, hash[:], now.UnixMilli()).Scan(&credential)
	if errors.Is(err, sql.ErrNoRows) {
		return op, ErrForbidden
	}
	if err != nil {
		return op, err
	}
	var node string
	err = tx.QueryRowContext(ctx, `SELECT q.agent FROM ci_container_deliveries d JOIN ci_credential_grants g ON g.credential=d.credential AND g.target=d.target JOIN node_operations q ON q.id=d.operation WHERE d.credential=? AND d.operation=?`, credential, id).Scan(&node)
	if err != nil {
		return op, err
	}
	if err = retireExpiredNodeOperations(ctx, tx, node, now); err != nil {
		return op, err
	}
	err = tx.QueryRowContext(ctx, `SELECT id,agent,generation,action,state,error FROM node_operations WHERE id=?`, id).Scan(&op.ID, &op.Agent, &op.Generation, &op.Action, &op.State, &op.Error)
	if err != nil {
		return op, err
	}
	return op, tx.Commit()
}
