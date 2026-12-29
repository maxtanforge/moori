package model

type SettingsReq struct {
	CPUPercent       int `json:"cpu_percent"`
	MemoryPercent    int `json:"memory_percent"`
	SustainedSeconds int `json:"sustained_seconds"`
}

type CreateTargetReq struct {
	URL string `json:"url"`
}
