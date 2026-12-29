package model

import (
	"github.com/maxtanforge/go-frame/collection"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/pipeline"
)

type IssueTokenReq struct {
	ID         string         `json:"id" v:"required,bytesmax=128"`
	TTLHours   int            `json:"ttl_hours" v:"min=1,max=26280"`
	NodeGrants []NodeGrantReq `json:"node_grants" v:"max=50,dive"`
	Grants     []GrantReq     `json:"grants" v:"max=50,dive"`
}

func (body IssueTokenReq) Command() pipeline.IssueCommand {
	grants := collection.Map(body.Grants, func(g GrantReq) pipeline.TargetGrant { return pipeline.TargetGrant(g) })
	nodes := collection.Map(body.NodeGrants, func(g NodeGrantReq) pipeline.NodeGrant { return pipeline.NodeGrant(g) })
	return pipeline.IssueCommand{ID: body.ID, TTLHours: body.TTLHours, Grants: grants, NodeGrants: nodes}
}

type NodeGrantReq struct {
	Node       string `json:"node" v:"required"`
	Generation int64  `json:"generation" v:"gt=0"`
}

type GrantReq struct {
	InstanceID   string `json:"instance_id" v:"required"`
	Project      string `json:"project" v:"required"`
	Target       string `json:"target" v:"required"`
	AllowPublish bool   `json:"allow_publish,omitempty"`
}

// CreateTargetReq accepts only the binding fields of a new environment.
type CreateTargetReq struct {
	Project              string `json:"project"`
	Target               string `json:"target"`
	Kind                 string `json:"kind"`
	Node                 string `json:"node"`
	Generation           int64  `json:"generation"`
	Container            string `json:"container,omitempty"`
	Repository           string `json:"repository,omitempty"`
	RegistryID           string `json:"registry_id,omitempty"`
	MigrationContainerID string `json:"migration_container_id,omitempty"`
	// A serialized empty draft may include this key. Only the server assigns it.
	InstanceID string `json:"instance_id,omitempty" v:"max=0"`
}

func (r CreateTargetReq) Binding() storage.CIPipelineTarget {
	return storage.CIPipelineTarget{
		Project: r.Project, Target: r.Target, Kind: r.Kind, Node: r.Node, Generation: r.Generation,
		Container: r.Container, Repository: r.Repository, RegistryID: r.RegistryID,
		MigrationContainerID: r.MigrationContainerID,
	}
}

type UpdateBindingReq struct {
	Decision       storage.BindingDecision  `json:"decision"`
	Before         storage.CIPipelineTarget `json:"before"`
	Next           storage.CIPipelineTarget `json:"next"`
	ConfirmRuntime bool                     `json:"confirm_runtime"`
}

type DeleteTargetReq struct {
	Before   storage.CIPipelineTarget `json:"before"`
	Decision storage.BindingDecision  `json:"decision"`
}
