# Phase 1 — Local Runtime Core

Menog OS Phase 1 is a fully offline, localhost-only runtime kernel. It provides agent lifecycle management, capability-based policy enforcement, an immutable audit log, a structured event bus, and a local React dashboard — all running in a single Node.js process with no external dependencies.

---

## Architecture Overview

```
┌───────────────────────────────────────────────────────────────┐
│                    React Dashboard (Vite)                      │
│           localhost:5173  →  proxy → localhost:7700            │
└─────────────────────────┬─────────────────────────────────────┘
                          │ HTTP (fetch /api/*)
┌─────────────────────────▼─────────────────────────────────────┐
│                 runtime-daemon  (Fastify)                      │
│                     localhost:7700                             │
│                   127.0.0.1 only guard                        │
└──┬──────────┬──────────┬──────────┬────────────────────────── ┘
   │          │          │          │
   ▼          ▼          ▼          ▼
runtime-  agent-    policy-   local-store
 core     kernel    engine    (SQLite WAL)
   │          │          │          │
   └──────────┴──────────┴──────────┘
                     │
               event-bus (in-memory ring buffer)
```

All components communicate through the **EventBus**. There are no HTTP calls between packages — all cross-package interaction is via TypeScript interfaces passed at construction time (dependency injection).

---

## Package Structure

```
menog-os/
├── packages/
│   ├── shared-types/       Zod schemas + TS types shared by all packages
│   ├── event-bus/          In-memory publish/subscribe with ring buffer
│   ├── local-store/        SQLite persistence (better-sqlite3) + AuditLog
│   ├── policy-engine/      Capability-list policy evaluation (deny-first)
│   ├── agent-kernel/       Agent lifecycle state machine
│   └── runtime-core/       Boot/shutdown orchestration, unified API
├── apps/
│   ├── runtime-daemon/     Fastify HTTP API (127.0.0.1 only)
│   └── dashboard/          React + Vite UI (proxied to daemon)
└── docs/
    └── phase-1-local-runtime-core.md  (this file)
```

### Package dependency graph (no cycles)

```
shared-types
    ↑
event-bus
    ↑
local-store  ←  policy-engine  ←  agent-kernel
                        ↑               ↑
                    runtime-core ───────┘
                        ↑
                  runtime-daemon
                        ↑
                    dashboard
```

---

## Runtime Flow

### Boot sequence (8 steps)

1. State set to `"booting"` — emits `runtime.lifecycle.state_changed { state: "booting" }`
2. `local-store.boot()` — opens SQLite WAL database, runs migrations
3. `policy-engine.boot()` — loads persisted policies (no-op in Phase 1)
4. `agent-kernel.boot()` — loads persisted agents (no-op in Phase 1)
5. Emits `runtime.lifecycle.boot`
6. State set to `"running"` (or `"degraded"` if a non-critical subsystem failed)
7. Emits `runtime.lifecycle.ready`
8. Emits `runtime.lifecycle.state_changed { state: "running" }`

Any **critical** subsystem failure aborts boot and sets state to `"error"`.

### Shutdown sequence (4 steps)

1. State set to `"stopping"`
2. Subsystems shut down in **reverse boot order**: agent-kernel → policy-engine → local-store
3. State set to `"stopped"`
4. Emits `runtime.lifecycle.state_changed { state: "stopped" }`

---

## Event Flow

The EventBus is an in-memory, synchronous publish/subscribe bus with a configurable ring buffer (default: 500 events).

```
publisher.publish(event)
    │
    ▼
bus.publish()  →  notifies all subscribers
    │
    ▼
bus.getRecentEvents()  →  ring buffer (newest-last order)
```

### Standard event types emitted in Phase 1

| Event type                          | Source         | When                          |
|-------------------------------------|----------------|-------------------------------|
| `runtime.lifecycle.state_changed`   | runtime-core   | Any state transition          |
| `runtime.lifecycle.boot`            | runtime-core   | After all subsystems boot     |
| `runtime.lifecycle.ready`           | runtime-core   | Runtime enters `running`      |
| `agent.lifecycle.registered`        | agent-kernel   | Agent registered              |
| `agent.lifecycle.state_changed`     | agent-kernel   | Agent state transitions       |
| `agent.lifecycle.removed`           | agent-kernel   | Agent removed                 |
| `policy.decision.allowed`           | policy-engine  | Capability explicitly allowed |
| `policy.decision.denied`            | policy-engine  | Capability denied             |
| `policy.decision.approval_required` | policy-engine  | Capability requires approval  |
| `audit.record.appended`             | local-store    | Audit record written          |

---

## Policy Flow

Policy evaluation uses a **deny-first** capability-list model. Every request must match an explicit allow rule — unknown capabilities default to `DENY`.

### Evaluation priority order

```
1. deniedCapabilities     → DENY             (immediate, no further checks)
2. requireApprovalCapabilities → REQUIRE_USER_APPROVAL
3. allowedCapabilities    → ALLOW
4. (no match)             → DENY             (default)
```

### Policy lifecycle

```
addPolicy({ id, agentId, allowedCapabilities, deniedCapabilities, requireApprovalCapabilities })
    │
    ▼
policyEngine.evaluate({ agentId, action, capability, resource })
    │
    ▼
PolicyDecision { verdict, reason, riskLevel, evaluatedCapability, ... }
    │
    ├──▶ EventBus.publish(policy.decision.*)
    └──▶ store.persistEvent(...)  [if store configured]
```

### Risk levels

| Risk level | When assigned                                   |
|------------|--------------------------------------------------|
| `NONE`     | ALLOW with no noted risk                        |
| `LOW`      | ALLOW with low-risk capability                  |
| `MEDIUM`   | REQUIRE_USER_APPROVAL                           |
| `HIGH`     | DENY on a sensitive capability                  |
| `CRITICAL` | DENY — capability is in deniedCapabilities list |

---

## Audit Flow

The audit log provides an **immutable, hash-chained** record of significant runtime events. It cannot be edited or deleted — the dashboard shows this explicitly.

```
auditLog.append({ actor, action, resource, decision, reason, correlationId })
    │
    ▼
HMAC-SHA256(payload) → payloadHash
previousHash = last record's hash (or genesis hash for first record)
    │
    ▼
store.persistEvent({ type: "audit.record", payload: AuditRecord })
    │
    ▼
bus.publish(audit.record.appended)
```

### Chain verification

Each audit record contains:
- `payloadHash` — HMAC-SHA256 of the record content
- `previousHash` — hash of the immediately preceding record

This allows offline tamper detection by re-computing hashes and verifying the chain.

---

## HTTP API Reference

Base URL: `http://127.0.0.1:7700`  
All endpoints reject non-localhost connections with `403 Forbidden`.

### System

| Method | Path              | Description                        |
|--------|-------------------|------------------------------------|
| GET    | `/health`         | Liveness check — `{ ok, state, version }` |
| GET    | `/runtime/status` | Full status with subsystem health  |
| GET    | `/events`         | Recent events from ring buffer     |
| GET    | `/audit`          | Audit records (newest first, limit 100) |

### Agents

| Method | Path                   | Body                        | Description                     |
|--------|------------------------|-----------------------------|---------------------------------|
| GET    | `/agents`              | —                           | List all registered agents      |
| POST   | `/agents/register`     | `RegisterAgentInput`        | Register a new agent → 201      |
| POST   | `/agents/:id/state`    | `{ state, reason? }`        | Transition agent lifecycle state |

**RegisterAgentInput**
```json
{
  "id": "agt-001",
  "name": "My Worker",
  "type": "WORKER",
  "capabilities": ["fs.read", "net.fetch"],
  "version": "1.0.0",
  "entrypoint": "agent.ts"
}
```

Valid `type` values: `WORKER`, `ORCHESTRATOR`, `OBSERVER`, `GATEWAY`

### Policy

| Method | Path                    | Body                  | Description                          |
|--------|-------------------------|-----------------------|--------------------------------------|
| POST   | `/policy`               | `AddPolicyInput`      | Register capability policy → 201     |
| DELETE | `/policy/:agentId`      | —                     | Remove policy for agent              |
| POST   | `/policy/evaluate`      | `EvaluatePolicyInput` | Evaluate a capability request        |
| GET    | `/policy/decisions`     | —                     | Persisted decisions (limit 100)      |

**AddPolicyInput**
```json
{
  "id": "policy-agt-001",
  "agentId": "agt-001",
  "allowedCapabilities": ["fs.read"],
  "deniedCapabilities": ["fs.write_private"],
  "requireApprovalCapabilities": ["net.external_call"]
}
```

**EvaluatePolicyInput**
```json
{
  "agentId": "agt-001",
  "action": "read",
  "capability": "fs.read",
  "resource": "/workspace/data.json"
}
```

### HTTP Error codes

| Status | Meaning                                      |
|--------|----------------------------------------------|
| 400    | Validation failure (Zod schema mismatch)      |
| 403    | Non-localhost connection rejected             |
| 404    | Agent not found                              |
| 409    | Agent ID already registered                  |
| 422    | Invalid state transition / business rule fail |
| 500    | Unexpected internal error                    |

---

## Test Instructions

### Prerequisites

```bash
node --version   # must be >= 20
pnpm --version   # must be >= 9
pnpm install
```

### Run all tests

```bash
pnpm test
# or
pnpm phase1:test
```

Tests run in **node** environment by default. Dashboard React tests run in **jsdom** (matched via `environmentMatchGlobs` in `vitest.config.ts`). No build step is required — vitest resolves workspace packages directly to their TypeScript source.

### Run a specific package

```bash
pnpm vitest run packages/policy-engine
pnpm vitest run apps/runtime-daemon
pnpm vitest run apps/dashboard
```

### Type-check without building

```bash
pnpm phase1:check
```

### Build all packages

```bash
pnpm phase1:build
```

### Start the runtime daemon (dev mode)

```bash
pnpm phase1:dev
# daemon listens on http://127.0.0.1:7700
```

### Start the dashboard (requires daemon running)

```bash
pnpm --filter dashboard dev
# dashboard at http://localhost:5173
```

---

## Known Limitations

### Phase 1 scope

- **No skill execution** — agents are registered and tracked but do not run code. Skill execution begins in Phase 2.
- **No network access** — all communication is localhost-only. No external API calls from agents.
- **In-memory event bus** — events do not survive process restart. The ring buffer holds the last ~500 events.
- **In-memory policy store** — policies are added via API and held in memory. Restart clears them. File-based policy loading is a stub.
- **SQLite only** — no cloud database, no replication. Database lives in the working directory (`agent_os.db`).
- **No authentication** — the localhost guard is the only security boundary. Do not expose port 7700 on a network interface.
- **Agent types** — only `WORKER`, `ORCHESTRATOR`, `OBSERVER`, `GATEWAY` are valid. Custom types require schema changes.
- **Single process** — no multi-process coordination, no clustering, no IPC.
- **No hot reload** — changing policies or agents requires API calls; there is no file-watch reload.

### Known rough edges

- `agentCount` and `eventCount` in `/runtime/status` reflect in-memory state, not the SQLite record count.
- Audit records are written asynchronously (fire-and-forget). Under extreme load a crash could lose the last record.
- Policy decisions are persisted via the EventBus → LocalStore path. If the store's `persistEvent` throws, the decision is still returned but may not be queryable later.
- The dashboard Vite dev server proxies `/api/*` to `127.0.0.1:7700`. If the daemon is not running, all API calls fail silently with a generic fetch error.

---

## Next Steps — Phase 2

Phase 2 will extend the runtime with:

1. **Skill execution** — agents can declare and execute skills via a sandboxed runtime (Worker threads or child processes).
2. **Persistent policy store** — policies saved to SQLite, loaded on boot, editable via the API.
3. **Agent persistence** — registered agents survive restarts.
4. **Multi-agent coordination** — orchestrator agents can spawn and direct worker agents.
5. **File-based policy rules** — YAML policy files watched for hot-reload.
6. **Event streaming** — SSE or WebSocket endpoint so the dashboard auto-updates without polling.
7. **Authentication** — API key or mTLS for the daemon, replacing the localhost-only guard.
8. **Metrics** — Prometheus-compatible `/metrics` endpoint with agent counts, decision rates, latency histograms.
9. **Remote agents** — a gateway agent type that can connect to a remote Menog OS instance.
10. **Phase 2 dashboard** — skill execution panel, real-time event stream, policy editor UI.
