// Package registrywire protects registry exchanges across TLS-terminating gateways.
package registrywire

import (
	"crypto/ecdh"
	"crypto/hpke"
	"encoding/base64"
)

const MediaType = "application/vnd.moori.registry-box.v1"
const Overhead = 32 + 16 // X25519 encapsulated key and GCM tag.
const PublicKeyHeader = "X-Moori-Registry-Public-Key"

var kem = hpke.DHKEM(ecdh.X25519())

type KeyPair struct {
	private hpke.PrivateKey
}

func Generate() (KeyPair, error) {
	key, err := kem.GenerateKey()
	return KeyPair{key}, err
}

func ParsePublic(value string) (hpke.PublicKey, bool) {
	data, err := base64.RawURLEncoding.Strict().DecodeString(value)
	if err != nil {
		return nil, false
	}
	key, err := kem.NewPublicKey(data)
	return key, err == nil
}

func (k KeyPair) PublicHeader() string {
	return base64.RawURLEncoding.EncodeToString(k.private.PublicKey().Bytes())
}

func Seal(public hpke.PublicKey, data []byte) ([]byte, error) {
	return hpke.Seal(public, hpke.HKDFSHA256(), hpke.AES128GCM(), []byte(MediaType), data)
}

func (k KeyPair) Open(data []byte) ([]byte, bool) {
	plain, err := hpke.Open(k.private, hpke.HKDFSHA256(), hpke.AES128GCM(), []byte(MediaType), data)
	return plain, err == nil
}

// The token and the reply key travel together inside the encrypted request.
// Replaying it can only produce a reply for the same Agent and operation.
type Request struct {
	Token    string
	Path     string
	Digest   string
	ReplyKey string
}
