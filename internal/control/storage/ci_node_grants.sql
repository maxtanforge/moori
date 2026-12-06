CREATE TABLE ci_node_grants (
    credential TEXT NOT NULL REFERENCES service_credentials(id),
    agent TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK(generation>0),
    PRIMARY KEY(credential,agent)
);

CREATE VIEW ci_effective_grants AS
 SELECT credential,project,target,can_publish,NULL AS agent,NULL AS generation FROM ci_credential_grants
 UNION ALL
 SELECT g.credential,t.project,t.id,1,g.agent,g.generation
 FROM ci_node_grants g JOIN agent_certificates c ON c.agent=g.agent AND c.generation=g.generation
 JOIN target_assignments a ON a.agent=g.agent AND a.generation=g.generation JOIN targets t ON t.id=a.target;

-- Remember the placement which authorized admission, including queued jobs
-- that do not yet have an assigned execution identity.
ALTER TABLE deployments ADD COLUMN ci_agent TEXT;
ALTER TABLE deployments ADD COLUMN ci_generation INTEGER;
CREATE TRIGGER pin_ci_admission_node AFTER INSERT ON deployments
 WHEN NEW.credential_id IS NOT NULL
 BEGIN
 UPDATE deployments SET (ci_agent,ci_generation)=(
    SELECT g.agent,g.generation FROM ci_effective_grants g
    WHERE g.credential=NEW.credential_id AND g.target=NEW.target AND g.agent IS NOT NULL
 ) WHERE id=NEW.id;
 END;

CREATE VIEW ci_deployment_grants AS
 SELECT d.id AS deployment,g.credential FROM deployments d JOIN ci_credential_grants g ON g.target=d.target
 WHERE d.ci_agent IS NULL
 UNION ALL
 SELECT d.id,n.credential FROM deployments d LEFT JOIN target_assignments a ON a.target=d.target
 JOIN ci_node_grants n ON n.agent=coalesce(d.ci_agent,d.agent,a.agent)
 AND n.generation=coalesce(d.ci_generation,d.generation,a.generation)
 JOIN agent_certificates c ON c.agent=n.agent AND c.generation=n.generation;
