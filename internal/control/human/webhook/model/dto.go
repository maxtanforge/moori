package model

type CreateReq struct {
	Node       string `json:"node"`
	Generation int64  `json:"generation"`
	Container  string `json:"container"`
	Repository string `json:"repository"`
	Project    string `json:"project,omitempty"`
	Target     string `json:"target,omitempty"`
	InstanceID string `json:"instance_id,omitempty"`
	RegistryID string `json:"registry_id,omitempty"`
}
