# AI 开工说明

这是一个从零开始的 Cloudflare 调度平台，不要按旧项目迁移，也不要恢复“一个服务一个 Worker”的微服务拆分。

## 第一原则

1. 一个主 Worker。
2. 一个主 D1。
3. 代码按 `src/modules/<domain>/` 逻辑分模块。
4. 不为模块创建独立 Worker、独立 D1、独立 KV。
5. Service Binding 与跨 Worker HTTP 不是默认方案。
6. Executor 是运行时角色，不等于 Worker 模块；Executor 可以是独立服务器、GitHub Actions 或其他执行环境。

## 权威边界

- D1：Task Definition / Task Run / 事件 / 幂等 / nonce / 审计等权威业务状态。
- R2：大结果、原始内容、完整日志、备份、后续离线 Outbox。
- DO：后续预算预留、域名限速等需要强一致协调的能力。
- KV：可重建缓存；禁止当锁、租约、精确计数器。
- Queue：后续异步通知/削峰；不是任务状态真相。

## M0

目标：单 Dispatcher Worker + 单 D1 + 单 shard + 单 Pull Executor 跑通可靠闭环。

必须保持：
- claim limit = 1
- lease = 120s
- heartbeat = 30s
- max total runtime = 15min
- HMAC window = ±300s
- max attempts = 3
- retry base/max = 10s / 15min
- inline result <= 64 KiB
- API body <= 256 KiB

M0 不做：
- Queue Push / Dispatch Outbox 投递
- 批量 Claim
- ingest / dataset registry
- DO 预算预留/结算
- 域名限速
- Cron / interval / cron expression
- 多 shard / 多 owner / 自动 failover
- server report
- R2 离线 Outbox
- 管理 UI / Serving API

## 可靠性语义

状态：
pending -> claimed -> running -> done
失败：
running -> retry_wait -> claimed
达到上限：
retry_wait -> dead

claimed lease 过期：回 pending，不增加 attempt_count/failure_count。
running lease 过期：failure_count + 1，然后 retry_wait/dead。

claim_count = 成功 Claim 次数。
attempt_count = 成功 Start 次数。
failure_count = 明确 Fail 或 running lease 过期次数。

不承诺 Exactly Once；采用至少一次执行 + 业务幂等。

## Claim

Claim 必须原子。禁止 SELECT 后无条件 UPDATE。

成功 Claim：
- 生成随机 claim_token
- D1 只存 SHA-256(claim_token)
- 返回一次明文 claim_token
- 写 executor_id / lease_until / fencing_token
- claim_count + 1
- 不增加 attempt_count

所有 Start / Heartbeat / Complete / Fail 都必须校验：
task id + status + executor + claim token hash + lease + fencing token。

## HMAC

签名原文：

timestamp.nonce.METHOD.PATH.hex(sha256(raw_body))

必须：
- raw body hash
- timestamp window
- nonce 至少 128 bit
- nonce hash 落 D1
- nonce 一次性消耗
- constant-time signature comparison
- Secret 只来自 Cloudflare secret / 环境注入
- Executor / Operator / Server Report 凭据隔离

## UI

UI_SPEC 优先级：
成本 > 用户成本 > 维护成本 > 可访问性/安全 > 美观。

默认：
- T0 静态
- T1 静态壳 + 缓存 JSON
- 内容页 0 JS
- 不引入 UI 框架
- 不轮询
- GET 使用 ETag / 条件请求
- 列表游标分页
- 浏览器不得持有 HMAC 密钥
- 管理后台通过 UI Gateway + 安全 Cookie

M0 不实现完整 UI；不要为了“看起来完整”提前引入 React/Vue。

## AI 修改规则

修改前先读：
1. `AI_CONTEXT.md`
2. `docs/ARCHITECTURE_SPEC_v0.3.md`
3. `docs/API_SPEC_v0.3.md`
4. `docs/M0_BACKLOG_v0.3.md`
5. `docs/UI_SPEC.md`

不要静默改变 API、状态机、计数语义、数据库职责或 M0 范围。
如果需要改变架构，先记录 ADR。
