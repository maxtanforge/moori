package release

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"
)

// NodeIdentity identifies the Agent generation that owns external Docker resources.
type NodeIdentity struct {
	Agent      string `json:"agent"`
	Generation int64  `json:"generation"`
}

func (n NodeIdentity) Valid() bool {
	return n.Agent != "" && len(n.Agent) <= 128 &&
		strings.TrimSpace(n.Agent) == n.Agent && n.Generation > 0
}

// Binding contains per-target configuration identity and secret version
// references. It must never contain resolved secret values.
type Binding struct {
	ExistingVolumeKeys     []string
	VolumeOwner            string
	VolumeGrants           map[string]string
	RequireExistingVolumes bool
	Target, ConfigVersion  string
	HealthTimeout          time.Duration
	ForceRecreate          bool
	Secrets                map[string]string
	SecretServices         map[string][]string
	ExternalNode           *NodeIdentity
}

type Snapshot struct {
	document               string
	digest                 string
	target                 string
	release                string
	secrets                map[string]string
	external               bool
	node                   NodeIdentity
	privateKeys            []string
	existingKeys           []string
	privateVolumes         bool
	requireExistingVolumes bool
	requiredVolumeGrants   map[string]string
}

type snapshotDocument struct {
	ExistingVolumeKeys     []string            `json:"existing_volume_keys,omitempty"`
	ForceRecreate          bool                `json:"force_recreate,omitempty"`
	Schema                 int                 `json:"schema"`
	Target                 string              `json:"target"`
	ConfigVersion          string              `json:"config_version"`
	HealthTimeoutNS        int64               `json:"health_timeout_ns"`
	ReleaseDigest          string              `json:"release_digest"`
	Compose                json.RawMessage     `json:"compose"`
	Secrets                map[string]string   `json:"secrets,omitempty"`
	SecretServices         map[string][]string `json:"secret_services,omitempty"`
	ExternalNode           *NodeIdentity       `json:"external_node,omitempty"`
	VolumeOwner            string              `json:"volume_owner,omitempty"`
	VolumeGrants           map[string]string   `json:"volume_grants,omitempty"`
	RequireExistingVolumes bool                `json:"require_existing_volumes,omitempty"`
}

func (s Snapshot) JSON() string                        { return s.document }
func (s Snapshot) Digest() string                      { return s.digest }
func (s Snapshot) Target() string                      { return s.target }
func (s Snapshot) ReleaseDigest() string               { return s.release }
func (s Snapshot) SecretReferences() map[string]string { return maps.Clone(s.secrets) }

func (s Snapshot) UsesExternalResources() bool { return s.external }
func (s Snapshot) ExternalNode() NodeIdentity  { return s.node }

func (r Release) Bind(b Binding) (Snapshot, error) {
	return r.bind(b, false)
}

func (s Snapshot) RequiredVolumeGrants() (map[string]string, error) {
	return maps.Clone(s.requiredVolumeGrants), nil
}
func (s Snapshot) PrivateVolumeKeys() []string { return slices.Clone(s.privateKeys) }
func (s Snapshot) ExistingVolumeKeys() []string {
	if s.requireExistingVolumes {
		return s.PrivateVolumeKeys()
	}
	return slices.Clone(s.existingKeys)
}
func (s Snapshot) UsesPrivateVolumes() bool      { return s.privateVolumes }
func (s Snapshot) RequiresExistingVolumes() bool { return s.requireExistingVolumes }

func (r Release) bind(b Binding, legacy bool) (Snapshot, error) {
	if r.digest == "" || b.Target == "" || b.ConfigVersion == "" || b.HealthTimeout <= 0 || b.HealthTimeout > 30*time.Minute {
		return Snapshot{}, errors.New("release, target, configuration version and health timeout up to 30 minutes are required")
	}
	// Legacy snapshots without a node remain readable for history and reconciliation.
	var node NodeIdentity
	if b.ExternalNode != nil {
		node = *b.ExternalNode
		if !node.Valid() {
			return Snapshot{}, errors.New("deployment requires a valid Agent identity")
		}
	}
	secrets, err := (SecretBindings{Secrets: b.Secrets, Services: b.SecretServices}).Canonical()
	if err != nil {
		return Snapshot{}, err
	}
	if err := r.validateSecretServices(secrets.Services); err != nil {
		return Snapshot{}, err
	}
	required, err := r.RequiredVolumeGrants()
	if err != nil {
		return Snapshot{}, err
	}
	var captured map[string]string
	if !legacy {
		if err := CheckVolumeGrants(required, b.VolumeGrants); err != nil {
			return Snapshot{}, err
		}
		captured = required
	}
	var resources struct{ Volumes map[string]resource }
	if err := json.Unmarshal([]byte(r.document), &resources); err != nil {
		return Snapshot{}, err
	}
	var privateKeys, existingKeys []string
	for key, v := range resources.Volumes {
		if v.External {
			continue
		}
		privateKeys = append(privateKeys, key)
		if !b.RequireExistingVolumes && slices.Contains(b.ExistingVolumeKeys, key) {
			existingKeys = append(existingKeys, key)
		}
	}
	slices.Sort(privateKeys)
	slices.Sort(existingKeys)
	private := len(privateKeys) > 0
	var owner string
	if private && b.VolumeOwner != "" {
		if len(b.VolumeOwner) != 32 {
			return Snapshot{}, errors.New("invalid deployment environment instance")
		}
		if _, err := hex.DecodeString(b.VolumeOwner); err != nil || strings.ToLower(b.VolumeOwner) != b.VolumeOwner {
			return Snapshot{}, errors.New("invalid deployment environment instance")
		}
		owner = b.VolumeOwner
	}
	input := snapshotDocument{
		ExistingVolumeKeys: existingKeys, VolumeOwner: owner, VolumeGrants: captured,
		RequireExistingVolumes: b.RequireExistingVolumes,
		Schema:                 1, ForceRecreate: b.ForceRecreate, Target: b.Target, ConfigVersion: b.ConfigVersion, HealthTimeoutNS: int64(b.HealthTimeout),
		ReleaseDigest: r.digest, Compose: json.RawMessage(r.document), Secrets: secrets.Secrets, SecretServices: secrets.Services,
	}
	if b.ExternalNode != nil {
		input.ExternalNode = &node
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		return Snapshot{}, err
	}
	if len(encoded) > 2*maxComposeBytes {
		return Snapshot{}, errors.New("execution snapshot exceeds 512 KiB")
	}
	return Snapshot{
		document: string(encoded), digest: hash(encoded), target: b.Target, release: r.digest,
		secrets: maps.Clone(secrets.Secrets), external: r.external, node: node,
		privateKeys: privateKeys, existingKeys: existingKeys, privateVolumes: private,
		requireExistingVolumes: b.RequireExistingVolumes, requiredVolumeGrants: required,
	}, nil
}

// ForVolumeRollback rechecks the original external bindings and requires
// private storage to already exist before any historical release can run.
func (s Snapshot) ForVolumeRollback(grants map[string]string, owner string) (Snapshot, error) {
	var input snapshotDocument
	if err := json.Unmarshal([]byte(s.document), &input); err != nil {
		return Snapshot{}, err
	}
	r, err := Compile(context.Background(), input.Compose, nil, nil, nil)
	if err != nil {
		return Snapshot{}, err
	}
	b := input.binding()
	if s.privateVolumes && b.VolumeOwner != "" && b.VolumeOwner != owner {
		return Snapshot{}, errors.New("rollback belongs to another environment instance")
	}
	b.VolumeOwner = owner
	b.VolumeGrants = grants
	b.RequireExistingVolumes = s.privateVolumes || b.RequireExistingVolumes
	return r.Bind(b)
}

func (d snapshotDocument) binding() Binding {
	return Binding{
		ExistingVolumeKeys: d.ExistingVolumeKeys, VolumeOwner: d.VolumeOwner, VolumeGrants: d.VolumeGrants, RequireExistingVolumes: d.RequireExistingVolumes,
		Target: d.Target, ConfigVersion: d.ConfigVersion, HealthTimeout: time.Duration(d.HealthTimeoutNS),
		ForceRecreate: d.ForceRecreate, Secrets: d.Secrets, SecretServices: d.SecretServices, ExternalNode: d.ExternalNode,
	}
}

// RebindExternalNode changes only the execution identity on a verified snapshot.
func (s Snapshot) RebindExternalNode(node NodeIdentity) (Snapshot, error) {
	if !s.node.Valid() || !node.Valid() || node.Generation != s.node.Generation {
		return Snapshot{}, errors.New("cannot change the generation of a bound snapshot")
	}
	var input snapshotDocument
	if err := json.Unmarshal([]byte(s.document), &input); err != nil {
		return Snapshot{}, err
	}
	input.ExternalNode = &node
	encoded, err := json.Marshal(input)
	if err != nil {
		return Snapshot{}, err
	}
	if len(encoded) > 2*maxComposeBytes {
		return Snapshot{}, errors.New("execution snapshot exceeds 512 KiB")
	}
	s.node, s.document, s.digest = node, string(encoded), hash(encoded)
	return s, nil
}

type Verified struct {
	ExistingVolumeKeys     []string
	VolumeOwner            string
	RequireExistingVolumes bool
	Target, Compose        string
	HealthTimeout          time.Duration
	ForceRecreate          bool
	Secrets                map[string]string
	SecretServices         map[string][]string
}

// Verify checks the wire bytes against the accepted digest, then reapplies
// Compose validation locally without resolving tags or contacting a registry.
func Verify(ctx context.Context, document, digest string) (Verified, error) {
	_, view, err := decodeSnapshot(ctx, document, digest, false)
	return view, err
}

// ParseSnapshot recovers the immutable typed value from a persisted document.
func ParseSnapshot(ctx context.Context, document, digest string) (Snapshot, error) {
	snapshot, _, err := decodeSnapshot(ctx, document, digest, true)
	return snapshot, err
}

func decodeSnapshot(ctx context.Context, document, digest string, history bool) (Snapshot, Verified, error) {
	if len(document) > 2*maxComposeBytes || hash([]byte(document)) != digest {
		return Snapshot{}, Verified{}, errors.New("snapshot digest mismatch or size limit exceeded")
	}
	var input snapshotDocument
	if err := json.Unmarshal([]byte(document), &input); err != nil {
		return Snapshot{}, Verified{}, err
	}
	r, err := Compile(ctx, input.Compose, nil, nil, nil)
	if err != nil {
		return Snapshot{}, Verified{}, err
	}
	timeout := time.Duration(input.HealthTimeoutNS)
	canonical, err := r.bind(input.binding(), history && input.VolumeGrants == nil)
	if err != nil {
		return Snapshot{}, Verified{}, err
	}
	if canonical.JSON() != document {
		return Snapshot{}, Verified{}, errors.New("snapshot is not canonical")
	}
	return canonical, Verified{
		ExistingVolumeKeys: input.ExistingVolumeKeys, VolumeOwner: input.VolumeOwner,
		RequireExistingVolumes: input.RequireExistingVolumes, Target: input.Target,
		Compose: r.Compose(), HealthTimeout: timeout, ForceRecreate: input.ForceRecreate,
		Secrets: input.Secrets, SecretServices: input.SecretServices,
	}, nil
}

func hash(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}
