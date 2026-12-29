package model

import (
	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/core/release"
)

type AdoptReq struct {
	Project string              `json:"project"`
	Compose string              `json:"compose"`
	Pins    map[string][]string `json:"pins"`
}

type RenderReq struct {
	Project        string                `json:"project"`
	Target         string                `json:"target"`
	Key            string                `json:"idempotency_key"`
	Node           *release.NodeIdentity `json:"node"`
	SnapshotDigest string                `json:"snapshot_digest"`
	release.TemplateOverrides
}

type MaintenanceReq struct {
	Compose        string               `json:"compose"`
	ForceRecreate  bool                 `json:"force_recreate"`
	Node           release.NodeIdentity `json:"node"`
	SnapshotDigest string               `json:"snapshot_digest"`
}

type SaveTemplateReq struct {
	Name        string                         `json:"name"`
	Description string                         `json:"description"`
	Compose     string                         `json:"compose"`
	Source      *storage.ConsoleTemplateSource `json:"source"`
	Parameters  release.TemplateParameters     `json:"parameters"`
}
