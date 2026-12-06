package storage

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"

	"github.com/maxtanforge/moori/internal/core/nodeops"
)

// Configuration values are sealed with the control vault key. Request metadata
// remains inspectable for authorization and claim fencing.
type storedNodeOperation struct {
	nodeops.Request
	ConfigCiphertext []byte            `json:"ci_config_ciphertext,omitempty"`
	ConfigFields     map[string]string `json:"ci_config_fields,omitempty"`
}

// UseCIContainerConfigKey sets the private vault key before workers and handlers start.
func (s *Store) UseCIContainerConfigKey(key SecretKey) { s.ciContainerConfigKey = key }

func (s *Store) ciContainerConfigCipher() (cipher.AEAD, error) {
	if s.ciContainerConfigKey == (SecretKey{}) {
		return nil, ErrSecretKey
	}
	block, err := aes.NewCipher(s.ciContainerConfigKey[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (s *Store) sealCIContainerConfig(id string, req nodeops.Request, config *nodeops.ContainerReleaseConfig) ([]byte, error) {
	cipher, err := s.ciContainerConfigCipher()
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}
	return json.Marshal(storedNodeOperation{
		Request: req, ConfigCiphertext: cipher.Seal(nil, nil, raw, []byte("ci-config:"+id)), ConfigFields: config.Fields(),
	})
}

func (s *Store) decodeNodeOperation(id string, raw []byte) (nodeops.Request, error) {
	var stored storedNodeOperation
	if err := json.Unmarshal(raw, &stored); err != nil {
		return stored.Request, err
	}
	req := stored.Request
	if len(stored.ConfigCiphertext) == 0 {
		return req, nil
	}
	cipher, err := s.ciContainerConfigCipher()
	if err != nil {
		return req, err
	}
	data, err := cipher.Open(nil, nil, stored.ConfigCiphertext, []byte("ci-config:"+id))
	if err != nil {
		return req, err
	}
	var config nodeops.ContainerReleaseConfig
	if err = json.Unmarshal(data, &config); err != nil {
		return req, err
	}
	if req.Action == nodeops.ContainerCreate {
		config.Apply(req.Edit)
	} else {
		req.ReleaseConfig = &config
	}
	return req, nil
}
