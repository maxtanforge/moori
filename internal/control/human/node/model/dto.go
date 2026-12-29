package model

import "github.com/maxtanforge/moori/internal/control/storage"

type EnrollReq struct {
	ID string `json:"id"`
}

type DeleteAgentReq struct {
	Generation int64 `json:"generation"`
}

type DisplayNameReq struct {
	DisplayName *string `json:"display_name"`
}

type VolumeGrantReq struct {
	storage.VolumeGrant
	Generation int64 `json:"generation"`
}
