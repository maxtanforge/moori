package agentwire

const KindUpgradePoll = "agent.upgrade.poll"
const KindUpgradeCommand = "agent.upgrade.command"

// UpgradePoll is evidence from the authenticated control session. Node and
// generation always come from the TLS peer, never from this message.
type UpgradePoll struct {
	WorkflowURL    string `json:"workflow_url,omitempty"`
	ContainerName  string `json:"container_name,omitempty"`
	ComposeProject string `json:"compose_project,omitempty"`
	ContainerID    string `json:"container_id"`
	ImageDigest    string `json:"image_digest"`
	Version        string `json:"version"`
	InstallMode    string `json:"install_mode"`
	UpgradeID      string `json:"upgrade_id,omitempty"`
	Phase          string `json:"phase,omitempty"`
	Decision       string `json:"decision,omitempty"`
	CandidateID    string `json:"candidate_id,omitempty"`
	Reason         string `json:"reason,omitempty"`
}
type UpgradeCommand struct {
	Action            string `json:"action,omitempty"`
	UpgradeID         string `json:"upgrade_id,omitempty"`
	SourceContainerID string `json:"source_container_id,omitempty"`
	SourceImage       string `json:"source_image,omitempty"`
	TargetImage       string `json:"target_image,omitempty"`
	TargetVersion     string `json:"target_version,omitempty"`
	CandidateID       string `json:"candidate_id,omitempty"`
	DeadlineMS        int64  `json:"deadline_ms,omitempty"`
}
