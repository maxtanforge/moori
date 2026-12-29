package model

import (
	"time"

	"github.com/maxtanforge/moori/internal/control/observability"
	"github.com/maxtanforge/moori/internal/control/storage"
)

type NodeCounts struct {
	Total     int `json:"total"`
	Online    int `json:"online"`
	Offline   int `json:"offline"`
	NeverSeen int `json:"never_seen"`
	Disabled  int `json:"disabled"`
}

type OverviewVO struct {
	Enabled            bool                       `json:"enabled"`
	NodeStateAvailable bool                       `json:"node_state_available"`
	Nodes              NodeCounts                 `json:"nodes"`
	Deployments        storage.DeploymentSummary  `json:"deployments"`
	Alerts             observability.AlertSummary `json:"alerts"`
}

type SettingsVO struct {
	Enabled          bool      `json:"enabled"`
	Custom           bool      `json:"custom"`
	CPUPercent       int       `json:"cpu_percent"`
	MemoryPercent    int       `json:"memory_percent"`
	SustainedSeconds int       `json:"sustained_seconds"`
	UpdatedBy        string    `json:"updated_by,omitempty"`
	UpdatedAt        time.Time `json:"updated_at,omitempty"`
	Targets          int       `json:"targets"`
}

type HistoryVO struct {
	observability.History
	Generation int64                     `json:"generation"`
	From       time.Time                 `json:"from"`
	Until      time.Time                 `json:"until"`
	Events     []storage.MonitoringEvent `json:"events"`
}

type AlertsVO struct {
	Generation int64                      `json:"generation"`
	Items      []observability.AlertEvent `json:"items"`
}

type TargetsVO struct {
	Items []storage.AlertTarget `json:"items"`
}

type NodeHealthVO struct {
	observability.Health
	Version string `json:"version,omitempty"`
}

type NodesVO struct {
	Enabled bool           `json:"enabled"`
	Items   []NodeHealthVO `json:"items"`
	Next    string         `json:"next,omitempty"`
}
