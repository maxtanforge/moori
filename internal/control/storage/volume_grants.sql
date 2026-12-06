CREATE TABLE volume_grants (
    target TEXT NOT NULL REFERENCES target_assignments(target) ON DELETE CASCADE,
    agent TEXT NOT NULL REFERENCES agent_certificates(agent) ON DELETE CASCADE,
    generation INTEGER NOT NULL CHECK(generation > 0),
    volume TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('ro','rw')),
    PRIMARY KEY(target,agent,generation,volume)
);

CREATE INDEX volume_grants_by_volume ON volume_grants(agent,generation,volume);

-- Returning to an old placement requires a fresh decision by an administrator.
CREATE TRIGGER volume_grants_placement_change AFTER UPDATE OF agent,generation ON target_assignments
WHEN NEW.agent != OLD.agent OR NEW.generation != OLD.generation
BEGIN
    DELETE FROM volume_grants WHERE target=OLD.target;
END;

CREATE VIEW volume_grant_placements AS
SELECT t.project,t.id AS target,t.instance_id,a.agent,a.generation
FROM targets t JOIN target_assignments a ON a.target=t.id
JOIN agent_certificates c ON c.agent=a.agent AND c.generation=a.generation
LEFT JOIN ci_container_targets b ON b.target=t.id
WHERE b.target IS NULL OR (b.agent=a.agent AND b.generation=a.generation);

-- Remember each private key once. A second deployment must find the original
-- data even after intervening releases stopped mounting the key.
CREATE TABLE materialized_volume_keys (
 target TEXT NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
 volume_key TEXT NOT NULL,
 PRIMARY KEY(target,volume_key)
);
INSERT OR IGNORE INTO materialized_volume_keys(target, volume_key)
 SELECT d.target,v.key FROM deployments d JOIN snapshots p ON p.deployment_id=d.id,
 json_each(p.document,'$.compose.volumes') v
 WHERE d.state='succeeded' AND coalesce(json_extract(v.value,'$.external'),0)=0;

CREATE TRIGGER remember_materialized_volumes AFTER UPDATE OF state ON deployments
WHEN NEW.state='succeeded' AND OLD.state<>'succeeded'
BEGIN
 INSERT OR IGNORE INTO materialized_volume_keys(target,volume_key)
 SELECT NEW.target,v.key FROM snapshots p,json_each(p.document,'$.compose.volumes') v
 WHERE p.deployment_id=NEW.id AND coalesce(json_extract(v.value,'$.external'),0)=0;
END;

-- Existing hooks keep their original name-only authority.
ALTER TABLE container_webhooks ADD COLUMN volume_instance_id TEXT NOT NULL DEFAULT '';
