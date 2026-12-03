# 调度平台 v0.3 — M0 开发执行清单（合并版）

## 1. M0 目标

在一个 Dispatcher Worker + 一个 D1 + 一个 shard + 一个 Pull Executor 上跑通可靠任务闭环。先证明任务不会被并发重复认领、旧执行权不能写入、任务状态可审计、失联可回收。

### M0 必须交付
- D1 任务 Definition/Run schema 与迁移。
- TaskStore：create/get/claim/start/heartbeat/complete/fail/reclaimExpired。
- HMAC、timestamp、nonce 防重放。
- claim_token hash + fencing token 校验。
- task_events 审计。
- Operator 最小创建入口（受保护 CLI 或 API）。
- 单 Executor demo.echo E2E。
- D1 并发 Claim、租约回收、旧 token、重复回传测试。
- healthz / readyz、结构化日志、CI migration。

### M0 明确不做
- Queue Push / Dispatch Outbox 投递。
- 批量 Claim（limit 固定 1）。
- ingest / dataset registry。
- DO 预算预留/结算、域名限速。
- Cron/interval/cron expression 与 misfire。
- 多 shard、多 owner、自动 failover、server report。
- R2 离线 Outbox、管理 UI、Serving API。

## 2. 与用户原方案的合并决策

| 原方案能力 | M0 处理 | 后续 |
|---|---|---|
| Envelope | 作为 API 传输快照保留 | M0 |
| claim/heartbeat/complete | 扩展为 claim/start/heartbeat/complete/fail | M0 |
| ingest/dataset | 暂缓，防止任意表写入 | M1 |
| shard-map / epoch | 单 shard 静态配置；fencing 仍写入任务 | M5 |
| usage_daily / budget | schema 预留，不做实时权威计数 | M2 |
| R2 Outbox | 不在 M0 接受离线结果 | M2 |
| report/server | 独立协议 | M3 |
| admin retry/cancel/list | 先 CLI 创建与只读查询 | M1 |
| 多入口 failover | Executor 地址配置先预留 | M3 |

## 3. 推荐目录

```text
/apps/dispatcher/src/{routes,services,middleware,cron}
/apps/executor/src/{client,runner,handlers}
/packages/core/src/{types,state-machine,retry-policy,config}
/packages/storage/src/{task-store,d1-task-store,migrations}
/packages/security/src/{hmac,nonce-store}
/packages/observability/src/logger
/tests/{unit,contract,integration,fixtures}
```

## 4. 工作包

| ID | 工作包 | 产出 | 验收条件 |
|---|---|---|---|
| M0-01 | 仓库与 CI | TS strict、lint、format、test、CI | PR 自动跑通 |
| M0-02 | 核心类型 | Definition/Run/Event/Envelope/Error 类型 | 编译通过，无平台对象泄漏到 core |
| M0-03 | 状态机 | 纯函数状态转换与错误映射 | 非法转换单测覆盖 |
| M0-04 | D1 Schema | `001_initial_v0.3.sql` | 空 D1 迁移成功，约束/索引检查通过 |
| M0-05 | TaskStore | create/get/claim/start/heartbeat/complete/fail/reclaim | 每个 mutation 都有条件谓词 |
| M0-06 | 原子 Claim | 单条 UPDATE RETURNING 或验证等价实现 | 两个并发请求最多一个成功 |
| M0-07 | 事件审计 | 状态变更与 task_events 同一 D1 batch | 状态变化均有事件 |
| M0-08 | HMAC | raw body hash、timestamp、nonce、恒定时间比较 | 错签名/过期/重放拒绝 |
| M0-09 | Executor API | claim/start/heartbeat/complete/fail/get/health | 契约测试通过 |
| M0-10 | Operator 创建 | CLI 或受保护 API + idempotency_records | 同 key 同内容返回原 run；不同内容冲突 |
| M0-11 | Executor Runner | HMAC client、poll、handler registry、heartbeat | demo.echo E2E 成功 |
| M0-12 | Lease Reclaim | claimed 与 running 超时分开处理 | 计数与状态正确 |
| M0-13 | 可观测性 | request_id/task_run_id/executor/shard/fencing 日志 | 不泄露 token/secret |
| M0-14 | 测试/故障注入 | unit/contract/D1 integration/concurrency | 发布门禁全过 |
| M0-15 | 部署回滚 | staging/prod、secrets、migration、smoke test | staging 演练通过 |
| M0-16 | 文档冻结 | 参数表、runbook、已知限制 | 文档与实现一致 |

## 5. 核心接口契约

```ts
interface TaskStore {
  createRun(input: CreateRunInput): Promise<TaskRun>;
  getRun(taskRunId: string): Promise<TaskRun | null>;
  claim(input: ClaimInput): Promise<ClaimedTask | null>;
  start(input: LeaseMutationInput): Promise<TaskRun>;
  heartbeat(input: HeartbeatInput): Promise<{ leaseUntil: number }>;
  complete(input: CompleteInput): Promise<TaskRun>;
  fail(input: FailInput): Promise<TaskRun>;
  reclaimExpired(now: number, limit: number): Promise<number>;
}
```

### 5.1 原子性要求
- Claim 的候选选择、owner 校验、状态修改必须在原子语句/事务中完成。
- Start/Heartbeat/Complete/Fail 的 UPDATE 必须同时校验 task id、status、executor、claim token hash、lease_until、fencing token。
- 更新影响 0 行时必须映射为明确错误，不得返回成功。
- task_events 与状态更新使用同一 D1 batch；D1 与 R2/Queue/DO 不构成跨服务事务。
- 在目标 D1 环境测试 `UPDATE ... RETURNING`、batch 事务语义与并发竞争。

### 5.2 计数规则
- claim：claim_count + 1。
- start：attempt_count + 1。
- fail：failure_count + 1。
- claimed lease 过期：回 pending，不加 attempt/failure。
- running lease 过期：failure_count + 1，进入 retry_wait/dead。

### 5.3 HMAC 与 Nonce
- 对 raw body 求 SHA-256。
- 签名原文严格按 API spec。
- 验签后 nonce hash 插入唯一表；并发重复插入只能一个成功。
- nonce 消耗后即使业务失败也不能复用。
- Secret 仅通过部署 Secret 注入，至少 32 bytes 随机值。

## 6. 测试矩阵

| 场景 | 预期 |
|---|---|
| 两个并发 Claim 争抢一个任务 | 仅一个拿到 claim token |
| Claim 后 Executor 崩溃、未 Start | lease 到期回 pending，attempt_count 不变 |
| Start 后 Executor 崩溃 | lease 到期进入 retry_wait/dead，failure_count +1 |
| 错 claim token | 409 LEASE_LOST |
| 旧 fencing token | 403 FENCING_TOKEN_STALE |
| 重复 nonce | 401 NONCE_REPLAY |
| 重复 complete（相同结果） | 幂等成功，不重复事件 |
| 重复 complete（不同结果） | 409 IDEMPOTENCY_CONFLICT |
| 同幂等键不同 payload | 409 IDEMPOTENCY_CONFLICT |
| D1 不可用 | 503，不伪造成功 |
| task_events 写入失败 | 与状态写入原子回滚，或按已验证事务语义处理 |
| reclaim job 重复运行 | 不重复增加 failure_count |

## 7. 初始参数

| 参数 | M0 初始值 |
|---|---:|
| claim limit | 1 |
| lease | 120 秒 |
| heartbeat | 30 秒 |
| max total runtime | 15 分钟 |
| HMAC window | ±300 秒 |
| API body | 256 KiB |
| inline result | 64 KiB |
| reclaim batch | 100 |
| max attempts | 3 |
| retry base/max | 10 秒 / 15 分钟 |
| nonce retention | 10 分钟（需大于时间窗并留安全余量） |

参数集中配置并在 staging 实测，不代表平台硬性限额。

## 8. 发布门禁
- [ ] 空 D1 从头迁移成功。
- [ ] D1 真实目标环境并发 Claim 测试通过。
- [ ] 旧 token / fencing / lease 无法写入。
- [ ] attempt_count 仅在 Start 成功时增加。
- [ ] claimed / running 过期回收语义正确。
- [ ] task_events 与状态变更一致。
- [ ] HMAC 重放、签名错误、时间偏差均拒绝。
- [ ] 日志无 secret、signature、claim token、敏感 payload。
- [ ] demo.echo 完整 E2E 成功。
- [ ] readyz 在 D1/schema/shard 异常时失败。
- [ ] staging 部署、回滚与 migration 演练通过。

## 9. 交付节奏
熟悉 TypeScript、Workers、D1 的单人开发参考估算：8–16 个工作日。若团队尚不熟悉 Cloudflare D1 或安全协议，应增加学习与验证时间。
