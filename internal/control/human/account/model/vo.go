package model

type SessionVO struct {
	ID             string `json:"id"`
	Username       string `json:"username"`
	PlatformAdmin  bool   `json:"platform_admin"`
	LocalExecution bool   `json:"local_execution"`
	LocalMessage   string `json:"local_message,omitempty"`
	ServerVersion  string `json:"server_version"`
}

type SetupVO struct {
	Required bool `json:"required"`
}
