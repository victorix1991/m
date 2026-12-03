-- Scheduler Platform v0.3 merged schema
-- Cloudflare D1 / SQLite. Migration: 001_initial_v0.3.sql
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
  state TEXT NOT NULL DEFAULT 'active'
    CHECK (state IN ('active','frozen','migrating')),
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
-- HMAC secrets are platform Secrets, NEVER stored in this table or D1.

CREATE TABLE IF NOT EXISTS task_definitions (
  definition_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  payload_template TEXT NOT NULL DEFAULT '{}',
  schedule_kind TEXT NOT NULL DEFAULT 'once'
    CHECK (schedule_kind IN ('once','interval','cron')),
  schedule_expr TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  next_fire_at INTEGER,
  misfire_policy TEXT NOT NULL DEFAULT 'run_once'
    CHECK (misfire_policy IN ('skip','run_once','catch_up_bounded')),
  overlap_policy TEXT NOT NULL DEFAULT 'forbid'
    CHECK (overlap_policy IN ('allow','forbid','replace')),
  max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1),
  max_catch_up INTEGER NOT NULL DEFAULT 1 CHECK (max_catch_up >= 0),
  priority INTEGER NOT NULL DEFAULT 100,
  default_executor TEXT,
  cost_estimate_json TEXT NOT NULL DEFAULT '{}',
  shard_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (shard_id) REFERENCES shard_ownership(shard_id)
);
CREATE INDEX IF NOT EXISTS idx_task_definitions_due
  ON task_definitions(enabled, next_fire_at);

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
  status TEXT NOT NULL CHECK (status IN
    ('pending','claimed','running','retry_wait','done','dead','cancelled','blocked')),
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
  completed_at INTEGER,
  FOREIGN KEY (definition_id) REFERENCES task_definitions(definition_id),
  FOREIGN KEY (shard_id) REFERENCES shard_ownership(shard_id)
);
CREATE INDEX IF NOT EXISTS idx_task_runs_claim
  ON task_runs(shard_id, status, next_run_at, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_task_runs_lease
  ON task_runs(status, lease_until);
CREATE INDEX IF NOT EXISTS idx_task_runs_definition
  ON task_runs(definition_id, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_task_runs_type_status
  ON task_runs(type, status, updated_at);

-- Idempotency lifetime is explicit and independent of TaskRun retention.
CREATE TABLE IF NOT EXISTS idempotency_records (
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  task_run_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, idempotency_key),
  FOREIGN KEY (task_run_id) REFERENCES task_runs(task_run_id)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_expiry
  ON idempotency_records(expires_at);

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
  created_at INTEGER NOT NULL,
  FOREIGN KEY (task_run_id) REFERENCES task_runs(task_run_id)
);
CREATE INDEX IF NOT EXISTS idx_task_events_run_time
  ON task_events(task_run_id, created_at);

CREATE TABLE IF NOT EXISTS request_nonces (
  principal_id TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (principal_id, nonce_hash)
);
CREATE INDEX IF NOT EXISTS idx_request_nonces_expiry
  ON request_nonces(expires_at);

-- Aggregated/observational ledger only. Strong reservation authority belongs in DO
-- or another explicitly atomic coordinator; do not increment this table per request.
CREATE TABLE IF NOT EXISTS usage_daily (
  day_utc TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('executor','shard','platform')),
  scope_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  settled INTEGER NOT NULL DEFAULT 0 CHECK (settled >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_utc, scope_type, scope_id, resource)
);

CREATE TABLE IF NOT EXISTS budget_reservation_refs (
  reservation_id TEXT PRIMARY KEY,
  task_run_id TEXT,
  scope_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  reserved_amount INTEGER NOT NULL CHECK (reserved_amount >= 0),
  settled_amount INTEGER,
  state TEXT NOT NULL CHECK (state IN ('reserved','settled','released','expired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (task_run_id) REFERENCES task_runs(task_run_id)
);

CREATE TABLE IF NOT EXISTS dispatch_outbox (
  outbox_id TEXT PRIMARY KEY,
  task_run_id TEXT NOT NULL,
  message_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sent','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (task_run_id) REFERENCES task_runs(task_run_id)
);
CREATE INDEX IF NOT EXISTS idx_dispatch_outbox_pending
  ON dispatch_outbox(status, next_attempt_at);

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
CREATE INDEX IF NOT EXISTS idx_admin_audit_target_time
  ON admin_audit(target_type, target_id, created_at);

CREATE TABLE IF NOT EXISTS server_reports (
  report_id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  sequence_no INTEGER NOT NULL,
  reported_at INTEGER NOT NULL,
  metrics_json TEXT NOT NULL,
  clock_skew INTEGER NOT NULL DEFAULT 0 CHECK (clock_skew IN (0,1)),
  received_at INTEGER NOT NULL,
  UNIQUE(host_id, sequence_no)
);
CREATE INDEX IF NOT EXISTS idx_server_reports_host_time
  ON server_reports(host_id, reported_at);

-- Seed: M0 single shard. Deployment must ensure executor_registry and owner IDs match.
INSERT OR IGNORE INTO shard_map_meta(singleton_id, map_version, updated_at)
VALUES (1, 1, unixepoch());

INSERT OR IGNORE INTO shard_ownership
  (shard_id, owner_executor, fencing_token, state, updated_at)
VALUES ('default', 'executor-m0', 1, 'active', unixepoch());
