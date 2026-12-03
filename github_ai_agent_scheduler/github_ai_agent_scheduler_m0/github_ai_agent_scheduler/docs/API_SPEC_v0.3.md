# 调度平台 API 规范 v0.3（合并版）

## 0. 版本与实施范围

本规范合并用户提供的 API v0.1 与调度平台 v0.2。统一使用 Task Definition / Task Run、`claimed` 状态、claim_count / attempt_count / failure_count 三种计数。

- Base URL：`https://<dispatcher-host>/v1`
- 时间：Unix 秒，UTC；RFC3339 仅用于人类可读展示。
- JSON 字段使用 snake_case。
- M0 实现 Executor 核心闭环与最小 Operator create；其他接口按阶段开放。
- 不承诺 Exactly Once；执行至少一次，Handler 必须幂等。

## 1. API 分组

| 分组 | 接口 | 阶段 |
|---|---|---|
| Executor | claim/start/heartbeat/complete/fail/task get | M0 |
| Operator | create task、list/get、retry/cancel、budget、shard-map mutation | M0 create；其余 M1+ |
| Data | ingest | M1 |
| Discovery | shard-map | M3/M5；M0 可用静态配置 |
| Server report | report/server | M3 |
| Health | healthz/readyz | M0 |
| Serving | 只读 API | M6 |

## 2. 鉴权

所有受保护请求使用 HMAC-SHA256。Header：
`X-Executor-Id`, `X-Timestamp`, `X-Nonce`, `X-Signature`, 可选 `X-Request-Id`。

签名原文：
```text
timestamp + "." + nonce + "." + METHOD + "." + PATH + "." + hex(sha256(raw_body))
```

- 时间窗默认 ±300 秒。
- nonce 至少 128 bit 随机；服务端存 SHA-256(nonce)，唯一键 `(principal_id, nonce_hash)`，并设置过期时间。
- 验签使用恒定时间比较；签名必须基于 raw body。
- nonce 写入成功后即消耗，即使业务逻辑失败也不可复用。
- Executor、Operator、Server Report 凭据完全隔离；密钥仅放 Secret。
- 权限 scope 最小化，执行器只能访问获准 shard/type/dataset。
- 不记录密钥、签名、完整 claim_token、Authorization 或敏感 payload。

## 3. 统一响应与错误

成功：
```json
{"data":{},"error":null,"request_id":"req_..."}
```
失败：
```json
{"data":null,"error":{"code":"LEASE_LOST","message":"Lease is no longer valid","retryable":false,"details":{}},"request_id":"req_..."}
```

| HTTP | code | 行为 |
|---:|---|---|
| 400 | VALIDATION_ERROR | 修正请求，不重试 |
| 401 | AUTH_FAILED / NONCE_REPLAY | 停止并告警 |
| 403 | EXECUTOR_FORBIDDEN / FENCING_TOKEN_STALE / EPOCH_STALE | 刷新映射或停止写入 |
| 404 | TASK_NOT_FOUND | 不重试 |
| 409 | INVALID_STATE / LEASE_LOST / IDEMPOTENCY_CONFLICT / VERSION_CONFLICT | 读取最新状态或放弃 |
| 413 | PAYLOAD_TOO_LARGE | 缩小请求 |
| 422 | UNKNOWN_DATASET / VALIDATION_FAILED | 修正数据 |
| 429 | BUDGET_EXHAUSTED / RATE_LIMITED | 遵守 Retry-After |
| 500 | INTERNAL | 有界重试 |
| 503 | UNAVAILABLE / DRAINING / DEPENDENCY_UNAVAILABLE | failover + 退避 |

Cloudflare 1027 等平台层非 JSON 错误由客户端视为入口不可用，切换备用地址并退避；不能假设 Worker 有机会返回自定义 JSON。

## 4. 数据对象

```ts
type TaskStatus =
  | "pending" | "claimed" | "running" | "retry_wait"
  | "done" | "dead" | "cancelled" | "blocked";

type TaskRun = {
  task_run_id: string;
  definition_id: string | null;
  type: string;
  schema_version: number;
  payload: unknown;
  idempotency_key: string;
  scheduled_for: number | null;
  priority: number;
  shard_id: string;
  status: TaskStatus;
  executor_id: string | null;
  fencing_token: number | null;
  lease_until: number | null;
  claim_count: number;
  attempt_count: number;
  failure_count: number;
  max_attempts: number;
  timeout_seconds: number;
  result_ref?: string | null;
  created_at: number;
  updated_at: number;
};
```

`claim_token` 只在成功 Claim 响应中返回一次；D1 只保存 hash，不属于 TaskRun 公共字段。

## 5. Executor API（M0）

### 5.1 `POST /v1/claim`

请求：
```json
{
  "shard_id":"default",
  "types":["demo.echo"],
  "limit":1,
  "lease_seconds":120
}
```
`executor_id` 从已验签身份读取，不信任 body 覆盖。M0 limit 最大为 1；M1 并发测试通过后可提升至 200（部署配置上限，不是默认值）。

成功：
```json
{
  "data":{"tasks":[{
    "task":{"task_run_id":"run_...","type":"demo.echo","schema_version":1,
      "payload":{"message":"hello"},"idempotency_key":"demo.echo:hello",
      "shard_id":"default","status":"claimed","fencing_token":1,
      "lease_until":1790000120,"claim_count":1,"attempt_count":0,
      "max_attempts":3,"timeout_seconds":60},
    "claim_token":"opaque-random-secret"
  }]},
  "error":null,"request_id":"req_..."
}
```
无任务返回 `tasks: []`。服务端在原子条件更新中校验 due/status/shard owner/type allowlist，写 token hash、lease、executor、fencing token、claim_count + 1。Claim 不增加 attempt_count。

### 5.2 `POST /v1/start`

请求：
```json
{"task_run_id":"run_...","claim_token":"...","fencing_token":1,"executor_version":"..."}
```
仅 `claimed → running`。校验 token、executor、lease、fencing。成功时 attempt_count + 1。重复 Start 对同一有效尝试幂等成功，不重复计数。

### 5.3 `POST /v1/heartbeat`

请求：
```json
{"task_run_id":"run_...","claim_token":"...","fencing_token":1,
 "extend_seconds":120,"progress":{"phase":"fetch","percent":35}}
```
仅有效 running lease 可续租。服务端限制最大总运行时长；progress 有大小限制，不得成为任意大 payload。

响应返回 `lease_until`、可选 `cancel_requested`。M0 可暂不实现 cancel 下发。

### 5.4 `POST /v1/complete`

请求：
```json
{"task_run_id":"run_...","claim_token":"...","fencing_token":1,
 "result":{"ok":true},"result_ref":null,"result_sha256":null}
```
要求 result 或 result_ref 至少一个。M0 inline result 建议 ≤64 KiB。仅有效 running lease 可完成。重复提交同一 attempt 的相同结果返回幂等成功；不同结果冲突。大结果先写 R2，再提交引用。

### 5.5 `POST /v1/fail`

请求：
```json
{"task_run_id":"run_...","claim_token":"...","fencing_token":1,
 "error":{"code":"UPSTREAM_TIMEOUT","message":"Timed out","retryable":true}}
```
服务端决定 retry_wait/dead 和 next_run_at；failure_count + 1。错误消息截断并脱敏。attempt_count 已在 Start 增加，Fail 不再增加。

### 5.6 `GET /v1/tasks/{task_run_id}`

Executor 只能读其授权 shard/type 范围内的任务；Operator 可读全局。不得返回 claim_token_hash 或凭据。

## 6. Data API（M1）

### `POST /v1/ingest`
请求：
```json
{"task_run_id":"run_...","claim_token":"...","fencing_token":1,
 "dataset":"feed_items","rows":[{"id":"...","title":"..."}]}
```
- dataset 必须在注册表白名单中；禁止任意表名/列名。
- schema、主键、字段白名单由代码注册。
- upsert 必须按业务主键幂等。
- 建议默认 ≤200 行、≤256 KiB；实际值配置化并压测。
- 大文本和原始网页直接写 R2，不能通过 ingest。
- ingest 必须校验当前 task attempt、token、fencing 与 dataset scope。

## 7. Operator API

所有写操作需要独立 Operator HMAC 凭据与 `Idempotency-Key`。

### 7.1 `POST /v1/admin/tasks`（M0 最小创建）
```json
{"type":"demo.echo","schema_version":1,"payload":{"message":"hello"},
 "idempotency_key":"demo.echo:hello","priority":100,
 "max_attempts":3,"timeout_seconds":60,"shard_id":"default","run_at":1790000000}
```
相同 key + 相同 request hash 返回原任务；相同 key + 不同 hash 返回 409。M0 可先用受保护 CLI 实现等价能力。

### 7.2 `GET /v1/admin/tasks`（M1）
支持 status/type/shard/executor/since/until/limit/cursor。使用索引与游标分页，不提供 payload 全文检索。

### 7.3 `GET /v1/admin/tasks/{id}`（M1）
返回 envelope、状态、计数、错误摘要、result_ref、时间线。

### 7.4 `POST /v1/admin/tasks/{id}/retry`（M1）
仅 dead 或允许重试的失败任务。必须记录操作者、reason、Idempotency-Key；默认创建新 attempt 语义或显式 reset policy，不允许静默覆盖历史。

### 7.5 `POST /v1/admin/tasks/{id}/cancel`（M1）
pending/retry_wait 可立即取消；running 设置 cancel_requested，执行器在 heartbeat 收到后协作退出。不能声称强制终止外部进程。

### 7.6 `GET /v1/admin/budget`（M2）
返回 UTC day、资源使用、预留、结算、阈值等级与数据来源说明。展示值是平台账本估算，不替代 Cloudflare 官方统计。

### 7.7 `POST /v1/admin/shard-map`（M5）
使用 expected_version 乐观锁。服务端自动递增被修改 shard 的 fencing token，并记录操作者/reason。不能由调用方自行指定 fencing token。

## 8. Discovery / shard map（M3/M5）

### `GET /v1/shard-map`
返回 map version、更新时间、每个 shard 的 owner、fencing token、允许的 endpoint 列表。支持 ETag / If-None-Match。执行器启动时读取，运行中收到 EPOCH_STALE 或 X-Map-Stale 时刷新。客户端刷新不是安全边界，服务端每次写操作仍需校验 fencing。

## 9. Server Report（M3）

### `POST /v1/report/server`
每台服务器独立密钥；host 必须绑定凭据；body 建议 ≤4 KiB；带 timestamp 与 sequence；服务端返回 `next_interval_seconds`。先缓冲/批量写 D1；重复 sequence 幂等；漏报由 Cron 告警。

## 10. Health API（M0）

- `GET /v1/healthz`：公开最少信息，只表示 Worker 可响应。
- `GET /v1/readyz`：检查 D1、最低 schema version、default shard active；不得把外部站点可用性纳入 readiness。
- 深度健康检查放在 Operator scope 下，不暴露内部依赖信息。

## 11. Executor 客户端行为与入口故障切换

- 入口地址列表配置化：主域名 → 备用域名 → workers.dev。
- 网络错误、超时、500/503：有界指数退避并切换地址；每次重签名，使用新 timestamp/nonce。
- 429：遵守 Retry-After，本轮停止新 Claim。
- 403 EPOCH_STALE：刷新 map；旧 token/fencing 不得继续写。
- 409 LEASE_LOST：停止该任务，不得盲目重试 complete。
- 所有入口不可用时，可把结果写入 R2 Outbox（M2）；Outbox 回收必须走同一在线校验流程，不能绕过 lease/fencing/attempt 校验。
- 客户端不得因网络失败自行把任务标记 done。

## 12. Outbox 规则（M2）

对象包含 kind、task_run_id、attempt_count、executor_id、fencing_token、idempotency_key、payload hash、created_at、body、signature。路径按 executor/date/random object id，不得把明文 claim_token 放在对象 key。Dispatcher 收取后验签、校验当前状态和 attempt，再执行正常 complete/ingest 逻辑。旧 attempt、已被接管的任务进入 rejected/quarantine，不得覆盖新结果。

## 13. 默认限制（均配置化）

| 项目 | M0 初始值 | 后续可调 |
|---|---:|---|
| claim limit | 1 | M1 压测后最多 200 |
| lease | 120 秒 | 按 type 配置 |
| heartbeat | 30 秒 | lease 的约 1/3 |
| max total runtime | 15 分钟 | 按 type 配置 |
| HMAC time window | 300 秒 | 可配置 |
| request body | 256 KiB | M1 压测后可提高 |
| inline result | 64 KiB | 大结果走 R2 |
| ingest rows | M1 默认 200 | 按 dataset 配置 |
| reclaim batch | 100 | 压测后调整 |
| max attempts | 3 | 按 type 配置 |
| retry base/max | 10 秒 / 15 分钟 | 按 type 配置 |
| nonce retention | time window + safety margin | 定期清理 |
| admin page size | 50 / max 200 | 游标分页 |

不得把用户原 API 中的 500 行、512 KiB、claim 200、600–900 秒 lease 直接作为全平台固定值；这些要通过真实 D1/Worker CPU 与请求成本测试后按 endpoint/type/dataset 单独配置。
