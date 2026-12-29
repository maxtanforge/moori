package model

import "github.com/maxtanforge/moori/internal/control/storage"

type ListVO struct {
	storage.CatalogPage[storage.Registry]
	CredentialsAvailable bool `json:"credentials_available"`
}
