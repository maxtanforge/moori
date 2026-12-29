package model

import "github.com/maxtanforge/moori/internal/core/nodeops"

type DeployReq struct {
	Project string `json:"project"`
	Target  string `json:"target"`
	Release string `json:"release"`
}

type RollbackReq struct {
	Note string `json:"note"`
}

type ContainerDeployReq struct {
	nodeops.ContainerReleaseConfig
	Project string `json:"project"`
	Target  string `json:"target"`
	Image   string `json:"image"`
}

type WebhookReq struct {
	Image string `json:"image"`
}
