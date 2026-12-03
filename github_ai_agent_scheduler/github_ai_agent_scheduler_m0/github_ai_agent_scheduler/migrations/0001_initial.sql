-- M0 initial schema.
-- Full source: 001_initial_v0.3.sql supplied with the project.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shard_map_meta (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  map_version INTEGER NOT NULL CHECK (map_version >= 1),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shard_ownership (
  shard_id TEXT PRIMARY KEY,
  owner_executor TEXT NOT NULL,
  fencing_token INTEGER NOT NULL CHECK (fencing_token >= 1),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','frozen','migrating')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS executor_registry (
  executor_id TEXT PRIMARY KEY,
  executor_kind TEXT NOT NULL CHECK (executor_kind IN ('cf-worker','actions','server')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  allowed_shards_json TEXT NOT NULL DEFAULT '[]',
  allowed_types_json TEXT NOT NULL DEFAULT '[]',
  scopes_json TEXT NOT NULL DEFAULT '[]',
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_runs (
  task_run_id TEXT PRIMARY KEY,
  definition_id TEXT,
  type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  payload TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  scheduled_for INTEGER,
  deadline_at INTEGER,
  priority INTEGER NOT NULL DEFAULT 100,
  shard_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','claimed','running','retry_wait','done','dead','cancelled','blocked')),
  executor_id TEXT,
  claim_token_hash TEXT,
  fencing_token INTEGER,
  lease_until INTEGER,
  next_run_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claim_count INTEGER NOT NULL DEFAULT 0 CHECK (claim_count >= 0),
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  timeout_seconds INTEGER NOT NULL DEFAULT 300 CHECK (timeout_seconds > 0),
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0,1)),
  result_json TEXT,
  result_ref TEXT,
  result_sha256 TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_task_runs_claim
ON task_runs(shard_id,status,next_run_at,priority,created_at);

CREATE INDEX IF NOT EXISTS idx_task_runs_lease
ON task_runs(status,lease_until);

CREATE TABLE IF NOT EXISTS idempotency_records (
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  task_run_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope,idempotency_key)
);

CREATE TABLE IF NOT EXISTS task_events (
  event_id TEXT PRIMARY KEY,
  task_run_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('dispatcher','executor','operator','system')),
  actor_id TEXT,
  from_status TEXT,
  to_status TEXT,
  fencing_token INTEGER,
  attempt_count INTEGER,
  claim_count INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS request_nonces (
  principal_id TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (principal_id,nonce_hash)
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day_utc TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('executor','shard','platform')),
  scope_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  settled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_utc,scope_type,scope_id,resource)
);

CREATE TABLE IF NOT EXISTS budget_reservation_refs (
  reservation_id TEXT PRIMARY KEY,
  task_run_id TEXT,
  scope_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  reserved_amount INTEGER NOT NULL,
  settled_amount INTEGER,
  state TEXT NOT NULL CHECK (state IN ('reserved','settled','released','expired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_outbox (
  outbox_id TEXT PRIMARY KEY,
  task_run_id TEXT NOT NULL,
  message_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_audit (
  audit_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  reason TEXT,
  request_id TEXT,
  before_json TEXT,
  after_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS server_reports (
  report_id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  sequence_no INTEGER NOT NULL,
  reported_at INTEGER NOT NULL,
  metrics_json TEXT NOT NULL,
  clock_skew INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  UNIQUE(host_id,sequence_no)
);

INSERT OR IGNORE INTO shard_map_meta(singleton_id,map_version,updated_at)
VALUES (1,1,unixepoch());

INSERT OR IGNORE INTO shard_ownership(shard_id,owner_executor,fencing_token,state,updated_at)
VALUES ('default','executor-m0',1,'active',unixepoch());

INSERT OR IGNORE INTO executor_registry(
  executor_id,executor_kind,enabled,allowed_shards_json,allowed_types_json,scopes_json,created_at,updated_at
) VALUES (
  'executor-m0','server',1,'["default"]','["demo.echo"]','["executor"]',unixepoch(),unixepoch()
);
