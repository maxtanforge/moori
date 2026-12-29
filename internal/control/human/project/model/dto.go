package model

type DeployReleaseReq struct {
	Target  string `json:"target" v:"required,bytesmax=128"`
	Release string `json:"release" v:"required,bytesmax=128"`
}

type ChangeMemberReq struct {
	Role string `json:"role"`
}

type NoteReq struct {
	Note string `json:"note"`
}

type ProvisionReq struct {
	Project    string `json:"project"`
	Target     string `json:"target"`
	Agent      string `json:"agent"`
	Generation int64  `json:"generation"`
	Local      bool   `json:"local"`
}
