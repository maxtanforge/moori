package model

import "github.com/maxtanforge/moori/internal/control/storage"

// Credential changes are accepted only on create and credential rotation.
type DetailsReq struct {
	Name             string `json:"name"`
	Host             string `json:"host"`
	RepositoryPrefix string `json:"repository_prefix"`
}

type CredentialReq struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type CreateReq struct {
	DetailsReq
	CredentialReq
}

type EnabledReq struct {
	Enabled *bool `json:"enabled"`
}

type BindingReq struct {
	storage.RegistryBinding
	Enabled *bool `json:"enabled"`
}
