package model

import (
	"time"

	"github.com/maxtanforge/moori/internal/control/storage"
	"github.com/maxtanforge/moori/internal/node/localinv"
)

type ResourcesVO struct {
	Capabilities []string           `json:"capabilities,omitempty"`
	Available    bool               `json:"available"`
	Agent        string             `json:"agent,omitempty"`
	Version      string             `json:"version,omitempty"`
	DisplayName  string             `json:"display_name,omitempty"`
	Contact      string             `json:"contact,omitempty"`
	LastContact  *time.Time         `json:"last_contact,omitempty"`
	Management   bool               `json:"management_available"`
	Generation   int64              `json:"generation,omitempty"`
	UpdatedAt    *time.Time         `json:"updated_at,omitempty"`
	Stale        bool               `json:"stale"`
	Message      string             `json:"message,omitempty"`
	Overview     *localinv.Overview `json:"overview,omitempty"`
}

type VolumeGrantsVO struct {
	Items []storage.VolumeGrant `json:"items"`
}
