package model

// IssuedTokenVO is only returned on issuance. List responses never contain the secret.
type IssuedTokenVO struct {
	ID    string `json:"id"`
	Token string `json:"token"`
}
