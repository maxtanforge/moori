package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"time"

	"github.com/maxtanforge/moori/internal/core/agenttoken"
)

const enrollmentLifetime = 30 * time.Minute

// BindAgentCertificate records the exact first response, allowing the same key
// to recover a lost reply. A single UPDATE serializes competing enrollments.
func (s *Store) BindAgentCertificate(ctx context.Context, token string, spki, proposed []byte) ([]byte, error) {
	if !agenttoken.Valid(token) || len(spki) == 0 || len(proposed) == 0 {
		return nil, ErrForbidden
	}
	digest := sha256.Sum256([]byte(token))
	now := time.Now().UnixMilli()
	var cert []byte
	err := s.db.QueryRowContext(ctx, `UPDATE agent_credentials
 SET node_spki=coalesce(node_spki,?),node_certificate=coalesce(node_certificate,?)
 WHERE token_hash=? AND revoked=0 AND recovery_pending=0 AND expires_ms>?
 AND ((node_spki IS NULL AND enrollment_until_ms>?) OR node_spki=?)
 AND EXISTS (SELECT 1 FROM agent_certificates a WHERE a.agent=agent_credentials.agent
 AND a.generation=agent_credentials.generation AND a.fingerprint=agent_credentials.token_hash)
 RETURNING node_certificate`, spki, proposed, digest[:], now, now, spki).Scan(&cert)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrForbidden
	}
	return cert, err
}

// AuthenticateAgentCertificate checks the current generation on every request.
// Exact DER distinguishes even successive issuances for the same public key.
func (s *Store) AuthenticateAgentCertificate(ctx context.Context, der []byte) (string, int64, error) {
	var agent string
	var generation int64
	err := s.db.QueryRowContext(ctx, `SELECT c.agent,c.generation FROM agent_credentials c
 JOIN agent_certificates a ON a.agent=c.agent AND a.generation=c.generation AND a.fingerprint=c.token_hash
 WHERE c.node_certificate=? AND c.revoked=0 AND c.recovery_pending=0 AND c.expires_ms>?`, der, time.Now().UnixMilli()).Scan(&agent, &generation)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrForbidden
	}
	return agent, generation, err
}
