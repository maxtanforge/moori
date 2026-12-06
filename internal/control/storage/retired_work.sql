-- Retain ownership separately from payloads, execution output and target names.
CREATE TABLE retired_work (
 kind TEXT NOT NULL,
 work TEXT NOT NULL,
 agent TEXT NOT NULL,
 generation INTEGER NOT NULL,
 project TEXT NOT NULL,
 disposition TEXT NOT NULL DEFAULT '',
 UNIQUE(kind,work,agent,generation)
);

CREATE TRIGGER remember_deleted_execution BEFORE DELETE ON deployments
WHEN OLD.execution_id IS NOT NULL AND OLD.agent IS NOT NULL AND OLD.generation IS NOT NULL
BEGIN
 INSERT INTO retired_work(kind,work,agent,generation,project)
 VALUES('execution',OLD.execution_id,OLD.agent,OLD.generation,OLD.project)
 ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER remember_deleted_operation BEFORE DELETE ON node_operations
WHEN OLD.state <> 'queued'
BEGIN
 INSERT INTO retired_work(kind,work,agent,generation,project)
 VALUES('operation',OLD.id,OLD.agent,OLD.generation,'')
 ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER bound_retired_work AFTER INSERT ON retired_work
BEGIN
 DELETE FROM retired_work WHERE rowid <= NEW.rowid-65536;
END;
