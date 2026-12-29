package model

import "github.com/maxtanforge/moori/internal/control/storage"

type TemplatesVO struct {
	Items []storage.ConsoleTemplate `json:"items"`
}
