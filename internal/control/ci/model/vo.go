package model

import (
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/deployment"
)

type AcceptedVO struct {
	ID string `json:"id"`
}

// DeploymentVO excludes the internal execution handle used to locate logs.
type DeploymentVO struct {
	WaitingReason string           `json:"waiting_reason,omitempty"`
	ID            string           `json:"id"`
	State         deployment.State `json:"state"`
	Error         string           `json:"error,omitempty"`
	Target        string           `json:"target"`
	Release       string           `json:"release"`
	RollbackOf    string           `json:"rollback_of,omitempty"`
}

func NewDeploymentVO(d storage.ServiceDeployment) DeploymentVO {
	return DeploymentVO{
		WaitingReason: d.WaitingReason, ID: d.ID, State: d.State, Error: d.Error,
		Target: d.Target, Release: d.Release, RollbackOf: d.RollbackOf,
	}
}
