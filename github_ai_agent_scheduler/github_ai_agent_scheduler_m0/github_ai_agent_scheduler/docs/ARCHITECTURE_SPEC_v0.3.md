# 调度平台架构与开发规范

| 项目 | 内容 |
|---|---|
| 版本 | v0.3（合并基线） |
| 日期 | 2026-12-02 |
| 适用范围 | Cloudflare Workers / D1 / R2 / DO，GitHub Actions 与自有服务器执行器 |
| 上游文档 | 用户提供的 `ARCHITECTURE_SPEC.md`、`API_SPEC.md`；此前 `ARCHITECTURE_SPEC_v0.2.md` |
| 配套文件 | `API_SPEC_v0.3.md`、`001_initial_v0.3.sql`、`M0_BACKLOG_v0.3.md` |

## 0. 文档约定

- **必须 / 不得**：硬性要求。
- **应当 / 不应当**：默认要求；例外必须记录理由。
- **可以**：可选能力。
- 限额数字只是部署配置的初始值，不是平台保证。统一放在 `limits.ts` / 环境配置中，禁止散落魔法数字。
- D1 是任务状态的权威来源；DO 可承载强一致预算/限速协调；R2 保存大对象、离线回传对象和备份；KV 只用于可重建缓存。

## 1. 目标与非目标

### 1.1 目标
1. 用统一任务模型覆盖 feed、爬虫、数据处理、服务器信息采集、数据整理和静态站构建。
2. 执行器可运行于 Workers、GitHub Actions、自有服务器；业务 Handler 尽可能与运行环境解耦。
3. 有预算、降级、幂等、租约、审计、恢复和迁移能力。
4. 入口域名、单个执行器或单个部署故障时，平台能在定义的 RPO/RTO 内恢复。

### 1.2 非目标
- M0 不追求高吞吐、秒级大规模调度。
- 不通过多账号拼接免费额度。
- 不在 M0 实现多 D1 自动切换、Queue Push、完整预算协调或多分片调度。
- 不承诺 Exactly Once；采用至少一次执行 + 业务幂等。

## 2. 总体架构与存储职责

| 层 | 职责 | 不得做的事 |
|---|---|---|
| Dispatcher | 到期扫描、认领、状态转换、路由、预算决策、鉴权 | 执行业务重活 |
| Executor | 按 type 执行 Handler，心跳与回传 | 直接写任务状态表 |
| Serving | 对外读库 API、动态页、静态页 | 参与任务调度 |
| Operator | 创建/查询/取消/重试/分片管理 | 复用 executor 凭据 |

| 存储 | 权威用途 | 禁止用途 |
|---|---|---|
| D1 | Task Definition、Task Run、事件、幂等记录、映射副本、审计摘要 | 大文本、完整日志、强一致高频计数器 |
| R2 | 原始网页、大结果、完整日志、备份、离线 Outbox 对象 | 高频小状态更新 |
| DO | 预算预留/结算、域名令牌桶、需要强一致的协调 | 大量业务记录 |
| KV | 配置缓存、映射缓存 | 锁、租约、精确计数器 |
| Queue | 异步通知与削峰 | 任务权威状态或长期存储 |

## 3. 核心语义

- **Task Definition**：任务定义/周期计划。
- **Task Run**：某一次具体执行实例。
- **Envelope**：跨执行器传输的任务快照，字段映射到 Task Run，不是第二套状态来源。
- **Claim**：Dispatcher 原子授予执行权。
- **Lease**：执行权有效期。
- **claim_token**：一次领取产生的随机秘密；只在响应中明文出现，D1 只存 hash。
- **Fencing Token**：分片归属每次切换递增的单调写入栅栏；旧持有者无法写入。
- **Map Version**：整个分片映射的乐观并发版本；与 fencing token 不同。
- **Outbox**：入口不可用时保存待回传数据；不是任务状态真相。
- **Idempotency Key**：标识一次逻辑任务创建/业务写入，不等同于 claim token。

## 4. 任务模型

### 4.1 Definition 与 Run 分离
周期计划保存在 `task_definitions`，每次触发产生一个 `task_runs`。一次性任务也直接创建 Task Run。Definition 修改不得追溯修改已经生成的 Run payload。

### 4.2 Envelope
跨执行器传输使用以下语义（字段可按 API schema 序列化）：

```json
{
  "task_run_id": "run_...",
  "definition_id": null,
  "type": "feed.fetch",
  "schema_version": 1,
  "payload": {},
  "idempotency_key": "feed.fetch:source:period",
  "priority": 5,
  "cost_estimate": {"req": 1, "d1_read": 20, "d1_write": 3, "subrequest": 10},
  "deadline": 1790000000,
  "shard_id": "feed",
  "fencing_token": 3,
  "attempt_count": 0
}
```

`cost_estimate` 只用于预算判断，不是实际计费依据。任务类型必须注册 schema、默认 shard、允许执行器、超时、重试策略、成本估算与 Handler 版本。

### 4.3 幂等
- 创建幂等：`(scope, idempotency_key)` + request hash；相同 key/相同内容返回原任务，不同内容返回冲突。
- 业务写入幂等：由 dataset 主键或业务唯一键 upsert。
- 回传幂等：同一 Task Run、同一有效 attempt 的重复 complete/fail 不重复产生状态副作用。
- 幂等记录有保留策略；不能依赖仅对活跃任务生效的唯一索引来保护长期重复请求。

## 5. 统一状态机、认领与租约

### 5.1 唯一状态集合
`pending → claimed → running → done`

失败路径：`running → retry_wait → claimed`；达到上限转 `dead`。人工取消转 `cancelled`；预算/策略暂不可执行可转 `blocked` 或保持 pending 并设置 next_run_at。

不再使用 `queued` 表示已认领。Queue 的 queued/delivered 是消息状态，不是 Task Run 状态。

### 5.2 计数语义
- `claim_count`：成功 Claim 次数，包括领取后未 Start。
- `attempt_count`：Start 成功次数；Claim 不增加。
- `failure_count`：明确 Fail 或 running lease 过期造成的失败次数。
- `attempt_count` 不得与 claim_count 混用；所有统计都以此口径实现。

### 5.3 原子 Claim
必须在 D1 中通过单条条件 UPDATE ... RETURNING 或已验证等价的原子事务完成：
- 任务到期、状态可领取；
- shard active，owner executor 匹配；
- executor 获准执行该 type；
- 当前 fencing token 写入任务；
- 生成随机 claim token，D1 仅存 hash；
- 写 lease_until、executor_id、claim_count + 1。
禁止先 SELECT 再无条件 UPDATE。

M0 `claim limit=1`。M1 经并发测试后才开放批量 Claim。

### 5.4 Start / Heartbeat / Complete / Fail
- Start：`claimed → running`，校验 token hash、executor、lease、fencing；Start 成功时 attempt_count + 1。
- Heartbeat：仅当前有效 running lease 可续租；设置最大总运行时间，禁止无限续租。
- Complete：仅当前有效 running lease 可完成；结果小对象可 inline，大对象先写 R2 并将 result_ref 写 D1。
- Fail：由服务端决定 retry_wait/dead，客户端不得指定任意 retry_at。
- 重复请求应返回幂等结果；过期 token 或 fencing 不匹配返回 LEASE_LOST / FENCING_TOKEN_STALE。

### 5.5 Lease 回收
- claimed 超时：回到 pending，不增加 attempt_count 或 failure_count（未开始执行）。
- running 超时：增加 failure_count，按重试策略进入 retry_wait 或 dead。
- reclaim job 可重复运行，更新必须有状态/lease 条件，且每次状态变化写 task_events。

### 5.6 重试
指数退避 + jitter：`delay = min(base * 2^failure_count, max) * (0.5 + rand())`。全局预算进入 critical 时暂停重试，优先保障首次执行的关键任务。人工 retry 必须记录操作者、原因和幂等请求 ID。

## 6. 触发、周期任务与投递模式

- M0 只实现一次性任务与手动触发；周期调度后续阶段启用。
- 后续周期调度只使用一个 Cron Trigger 扫描到期 Definition；少量秒级任务才考虑 DO alarm。
- misfire 策略：skip / run_once / catch_up_bounded；overlap 策略：allow / forbid / replace，必须在 Definition 上显式声明。
- Pull 是 M0 默认。Executor 主动 Claim。
- Push/Queue 是后续可选模式。Queue 只携带 task_run_id / shard / map version 等通知；消费端仍需向 D1 验证并领取执行权。
- Push 模式必须使用 Dispatch Outbox，防止 D1 状态提交成功但 Queue 消息未发出。

## 7. 执行器与任务类型注册

- Handler 业务逻辑尽可能纯函数化；IO、存储、日志、取消信号通过显式 context 注入。
- `type` 使用 `domain.action` 小写命名。
- 注册表必须包含 schema_version、payload validator、allowed_executors、default_shard、timeout、max_attempts、cost_estimate、result schema。
- 任务 handler 必须业务幂等；禁止假设一次且仅一次执行。
- 执行器身份与 Operator 身份分离，密钥独立、最小权限，建议至少每 90 天轮换。

## 8. API 分组与安全

API 分为：
1. Executor：claim/start/heartbeat/complete/fail/ingest/shard-map/task status。
2. Operator：create/list/get/retry/cancel/budget/shard-map mutation。
3. Server report：服务器独立凭据上报。
4. Serving：只读、游标分页、缓存，不暴露租约和内部字段。
5. Health：最少信息的公开 healthz；readyz 检查 D1/schema/shard。

所有写接口必须幂等。HMAC 签名原文：
`timestamp.nonce.METHOD.PATH.hex(sha256(raw_body))`。
必须校验时间窗、nonce 唯一、恒定时间比较；nonce hash 落 D1。签名基于 raw body，不能 JSON parse 后重序列化再验签。管理密钥不得用于 Executor。

## 9. 分片、Epoch、Fencing 与切换

- 按业务职责分片，不按额度分片；一个 shard 同一时刻只有一个 owner。
- Map Version 是全局配置版本，更新采用 expected_version 乐观锁。
- Fencing Token 是每个 shard 的单调递增写入栅栏，归属切换必须 +1。
- 所有任务在 Claim 时记录 fencing token；Start/Heartbeat/Complete/Fail/ingest 都校验当前值。
- shard-map API 返回 version、owner、epoch/fencing token、endpoint 顺序。
- 切换时先冻结旧 owner 或将 shard 标记 migrating，再导入/确认数据，更新 owner 与 fencing token，最后开放新 owner。
- 原执行器仍在运行也不能用旧 fencing token 写入。不能仅依赖客户端主动刷新 map。

## 10. 预算、资源隔离与降级

预算维度按 executor / shard / UTC day / resource 记录：Worker requests、D1 rows read/write、Queue operations、subrequests、Actions minutes、DO requests、R2 operations/storage。`usage_daily` 是汇总/观察数据；强一致预留与并发扣减由 DO 或明确的原子协调层承担。

阈值建议：
- <70% 正常；
- 70–90% 降低低优先级任务频率；
- 90–100% 暂停重试、只保留关键任务；
- 触顶前停止新派发，保留安全余量给 health / recovery / public serving。

必须区分预估成本、预留、实际结算、释放/冲正。预算预留必须有 reservation id 和幂等结算。预算系统故障时采用明确 fail-open/fail-closed 策略，不能静默超额。

域名级限速由 DO token bucket 管理最小间隔、并发上限、失败退避；遵守 robots 与站点条款。SSRF 防护需阻止 loopback、私网、link-local、metadata IP、非 HTTP(S)、DNS rebinding 与重定向绕过。

## 11. Ingest、Outbox 与数据持久化

- `ingest` 仅允许注册 dataset；禁止客户端传任意表名/列名。
- Dataset 定义主键、schema、字段白名单、最大行数、最大 body、upsert 语义。
- 原始网页、大日志和大结果直接写 R2，D1 保存引用、hash、size、content type。
- Outbox 是离线回传缓冲，不自动授予过期任务执行权。
- 离线对象必须签名，包含 task_run_id、attempt、executor、claim token hash/凭据证明、fencing token、idempotency key、payload hash、created_at。
- Outbox 消费必须走与在线回传同一套校验逻辑；旧 attempt、旧 fencing、已被新 attempt 接管的结果拒绝或进入 quarantine，不能覆盖当前状态。
- 对象处理后归档到 done/rejected，保留审计元数据；清理策略与备份策略分离。

## 12. 备份、恢复与数据对账

- 明确每类数据 RPO/RTO；任务状态、业务数据、R2 原文分别定义。
- D1 与关键 R2 每日导出到账号外；备份必须季度恢复演练。
- 恢复后 reconciliation：扫描任务状态、租约、Outbox、幂等记录、R2 对象引用和业务主键。
- 不允许把“备份文件存在”视为恢复成功；恢复演练需验证完整任务闭环。

## 13. 服务器上报

`report/server` 是独立协议：每台服务器独立凭据、host 与凭据绑定、序号/时间戳去重、请求体上限、服务端控制上报间隔。先缓冲后批量写 D1；漏报检测由 Cron 负责。M0 不实现。

## 14. 数据生命周期

为 Task Run、task_events、nonce、幂等键、usage 汇总、server reports、R2 原文、Outbox、备份分别定义保留期。清理任务必须分批、可恢复、限速，不得在热路径全表扫描删除。

## 15. 可观测性与告警

统一关联字段：request_id、task_run_id、definition_id、executor_id、shard_id、map_version、fencing_token、attempt_count、event_id。禁止记录 secret、完整签名、claim token、Cookie、Authorization、敏感 payload。

核心指标：pending age、claim latency、lease expiry、retry/dead rate、claim conflict、D1 read/write、预算预留失败、outbox backlog/age、executor heartbeat、server report lateness。告警需聚合、抑制风暴并提供 runbook。

## 16. 工程规范

- TypeScript strict；核心状态机为纯函数。
- TaskStore 是唯一写任务表的抽象；业务 Handler 不依赖 D1 binding。
- 所有 SQL mutation 必须条件更新并检查 changes。
- D1 batch 只保证 D1 内操作；不得把 Queue/R2/DO 调用假装成同一事务。
- CI 必须运行 migration、类型检查、单测、契约测试、D1 集成测试和并发 Claim 测试。
- D1 目标环境测试是发布门禁；本地 SQLite 通过不等于 D1 并发正确。

## 17. M0 范围与后续阶段

| 阶段 | 交付 |
|---|---|
| M0 | 单 Dispatcher、单 D1、单 shard、单 Executor、Pull、一次性任务、HMAC、claim/start/heartbeat/complete/fail、reclaim、事件审计 |
| M1 | 多任务批量、ingest/dataset registry、管理查询/重试/取消、Cron Definition、Queue Push + Outbox |
| M2 | DO 预算预留/结算、域名限速、R2 大结果、离线 Outbox |
| M3 | Actions / server 执行器、server report、多入口 failover |
| M4 | 备份恢复演练、告警、容量与故障注入 |
| M5 | 多 shard owner 切换、分片 map 管理、fencing 全链路 |
| M6 | Serving API、动态页、静态页构建与可迁移部署 |

## 附录 A：任务类型注册表最低字段

`type, schema_version, allowed_executors, default_shard, payload_schema, result_schema, timeout_seconds, max_attempts, retry_policy, cost_estimate, dataset_permissions, idempotency_strategy`。

## 附录 B：新增任务类型检查清单

- [ ] 明确 payload/result schema 与版本兼容策略
- [ ] 明确业务幂等键
- [ ] 声明执行器、shard、超时、重试与预算成本
- [ ] 标注外部网络访问、SSRF 风险、域名限速与 robots 要求
- [ ] 大结果写 R2，D1 只存引用
- [ ] 有单测、契约测试、故障恢复测试
- [ ] 日志脱敏且可观测
