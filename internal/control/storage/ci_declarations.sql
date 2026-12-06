CREATE TABLE ci_declarations (
 target TEXT PRIMARY KEY REFERENCES targets(id) ON DELETE CASCADE,
 source TEXT NOT NULL,
 runtime_hash TEXT NOT NULL,
 runtime_state TEXT NOT NULL DEFAULT '{}',
 registry_hosts TEXT NOT NULL DEFAULT '[]',
 container_id TEXT NOT NULL DEFAULT '',
 adopted_id TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL DEFAULT 0,
 revision_required INTEGER NOT NULL DEFAULT 0,
 run_number INTEGER NOT NULL DEFAULT 0,
 last_operation TEXT NOT NULL DEFAULT ''
);
CREATE TABLE ci_declaration_runs (
 operation TEXT PRIMARY KEY,
 target TEXT NOT NULL REFERENCES ci_declarations(target) ON DELETE CASCADE,
 node TEXT NOT NULL,
 generation INTEGER NOT NULL,
 credential TEXT NOT NULL REFERENCES service_credentials(id),
 delivery_key TEXT NOT NULL,
 body_hash TEXT NOT NULL,
 revision INTEGER NOT NULL,
 run_url TEXT NOT NULL,
 commit_sha TEXT NOT NULL,
 UNIQUE(target,delivery_key)
);
