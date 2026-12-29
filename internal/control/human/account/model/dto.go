package model

type CredentialsReq struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type PasswordChangeReq struct {
	Current     string `json:"current"`
	Replacement string `json:"replacement"`
}

type ChangeAccountReq struct {
	Username    string `json:"username"`
	Current     string `json:"current"`
	Replacement string `json:"replacement"`
}
