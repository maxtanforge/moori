-- The 0.2 primary grant was stored on the credential; additional grants
-- already live in ci_credential_grants. Preserve the original token hashes.
INSERT INTO ci_credential_grants(credential,project,target,can_publish)
SELECT id,project,target,can_publish FROM service_credentials;

-- Primary-target CI requests used the raw delivery key through 0.2.1.
-- Other targets and integration callers already have distinct namespaces.
UPDATE deployments SET request_key='target/'||target||'/'||request_key
WHERE caller='service:'||credential_id AND EXISTS (
 SELECT 1 FROM service_credentials c WHERE c.id=deployments.credential_id AND c.target=deployments.target
);

DROP VIEW ci_credential_scopes;
CREATE TEMP TABLE credential_copy AS SELECT id,token_hash,expires_ms,revoked FROM service_credentials;
DROP TABLE service_credentials;
CREATE TABLE service_credentials (
    id TEXT PRIMARY KEY NOT NULL,
    token_hash BLOB UNIQUE NOT NULL CHECK (length(token_hash) = 32),
    expires_ms INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
);
INSERT INTO service_credentials(id,token_hash,expires_ms,revoked)
SELECT id,token_hash,expires_ms,revoked FROM credential_copy;
DROP TABLE credential_copy;

-- Rebuild to give existing and future environments the same random ID default.
CREATE TEMP TABLE target_copy AS SELECT id,project,last_success,restore_epoch FROM targets;
DROP TABLE targets;
CREATE TABLE targets (
    instance_id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    id TEXT PRIMARY KEY NOT NULL,
    project TEXT NOT NULL,
    last_success TEXT NOT NULL DEFAULT '',
    restore_epoch TEXT NOT NULL DEFAULT '',
    UNIQUE (project, id)
);
INSERT INTO targets(id,project,last_success,restore_epoch)
SELECT id,project,last_success,restore_epoch FROM target_copy;
DROP TABLE target_copy;
CREATE TRIGGER audit_target_register AFTER INSERT ON targets BEGIN
    INSERT INTO project_audit(project,action,actor,subject)
    VALUES (NEW.project,'target.registered','local',NEW.id);
END;
