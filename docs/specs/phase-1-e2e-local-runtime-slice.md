# Spec: Phase 1 End-to-End Local Runtime Slice

**Status:** Draft  
**Phase:** 1  
**Kind:** Feature  

---

## 1. Problem

Phase 1 packages (event-bus, local-store, policy-engine, agent-kernel, runtime-core) are built and individually tested. The runtime daemon and dashboard exist. But there is no single document that defines the **complete running system** — what "Phase 1 working locally" means, how to start it, and what the user should be able to verify end-to-end.

Without this, a developer picking up the repo cannot:
- know what commands to run to get a working local system
- trace the causal chain from agent registration to audit record
- verify that all components are wired together correctly in a live process

---

## 2. Goal

Define and verify one complete, running, **fully offline** slice of Menog OS that a developer can start in two terminal windows and exercise from a browser. No cloud dependency. No external services.

---

## 3. Scope

### In scope

- Runtime daemon started via `pnpm phase1:dev`
- Dashboard started via `pnpm --filter dashboard dev`
- Full 11-step end-to-end flow exercised manually and via integration tests
- Root `README.md` that walks a developer through the complete flow
- All acceptance criteria verified by `pnpm phase1:test`

### Out of scope

- Phase 2 features (skill execution, remote agents, SSE streaming, auth)
- Production deployment, cloud infrastructure, containers
- Multi-process or clustered runtime

---

## 4. End-to-End Flow

The following is the canonical Phase 1 flow. Each step must be observable — either in the terminal, the dashboard, or a test assertion.

```
Step  Component            Observable signal
───   ──────────────────   ──────────────────────────────────────────────────
 1    runtime-daemon       Process starts; Fastify binds to 127.0.0.1:7700
 2    runtime-core         GET /health → { ok: true, state: "running" }
 3    event-bus            GET /events → array includes runtime.lifecycle.boot
 4    local-store          GET /runtime/status → subsystems[local-store].status = "HEALTHY"
 5    policy-engine        GET /runtime/status → subsystems[policy-engine].status = "HEALTHY"
 6    dashboard            Browser opens localhost:5173; Overview card shows "running"
 7    agent registration   POST /agents/register → 201; GET /agents → agent appears
 8    agent event          GET /events → includes agent.lifecycle.registered
 9    policy evaluation    POST /policy/evaluate → 200; verdict in response body
10    audit record         GET /audit → record with decision matching step 9
11    dashboard update     Agents tab shows agent; Events tab shows event; Audit tab shows record
```

Every row in the table is a verifiable claim. Integration tests assert rows 1–10. Row 11 is verified by the dashboard E2E test suite.

---

## 5. Components and Responsibilities

### `packages/event-bus`
Synchronous in-memory pub/sub. Holds a ring buffer of the last N events.  
Phase 1 role: carries runtime lifecycle and agent lifecycle events. No persistence.

### `packages/local-store`
SQLite WAL database (better-sqlite3). Provides `LocalStoreApi` (snapshots + `persistEvent`) and `AuditLogApi` (append-only, HMAC-chained).  
Phase 1 role: persists audit records and policy decision events. Source of truth for the Audit and Policy views.

### `packages/policy-engine`
Capability-list evaluator. One policy per agentId. Priority: deny > requireApproval > allow > default-deny.  
Phase 1 role: enforces every capability request; emits `policy.decision.*` events; persists decisions.

### `packages/agent-kernel`
Agent lifecycle state machine. States: REGISTERED → ACTIVE / PAUSED / STOPPED / ERROR.  
Phase 1 role: registers agents, validates inputs, manages state transitions, emits `agent.lifecycle.*` events.

### `packages/runtime-core`
Orchestrates boot/shutdown of all subsystems. Exposes `MenogOSRuntimeApi` with `registerAgent` and `evaluatePolicy` delegates.  
Phase 1 role: single entry point for the daemon to boot and use the full stack.

### `apps/runtime-daemon`
Fastify HTTP server bound to `127.0.0.1:7700`. Enforces localhost-only guard. Routes all API calls to the runtime stack.  
Phase 1 role: exposes the runtime as a local HTTP API consumed by the dashboard and integration tests.

### `apps/dashboard`
React + Vite SPA at `localhost:5173`. Proxies `/api/*` to `127.0.0.1:7700`.  
Phase 1 role: provides a human-readable window into system state — no business logic of its own.

---

## 6. Acceptance Criteria

Each criterion maps to one or more verifiable assertions.

### AC-1: Full flow works locally without cloud dependency

- `pnpm phase1:dev` starts the daemon with no network calls to external hosts
- `GET /health` returns `{ ok: true }` within 2 seconds of process start
- All subsystems reach `HEALTHY` status during boot
- Stopping the process leaves no background processes

**Verified by:** Manual start + `GET /health`; integration test "runtime boot" describe block.

---

### AC-2: Agent registration emits an event

- `POST /agents/register` with a valid payload returns `201` and `state: "REGISTERED"`
- Immediately after, `GET /events` contains an event of type `agent.lifecycle.registered`
- The event payload includes the agent's `id`

**Verified by:** Integration test "register test agent" + "GET /agents" + "dashboard endpoints — GET /events".

---

### AC-3: Policy decision is logged to the audit trail

- `POST /policy` adds a policy for the registered agent
- `POST /policy/evaluate` with an allowed capability returns `verdict: "ALLOW"`
- `POST /policy/evaluate` with a denied capability returns `verdict: "DENY"`
- After both evaluations, `GET /audit` returns at least one record with `decision` matching the verdict
- Each audit record has `payloadHash` and `previousHash` (chain integrity)

**Verified by:** Integration test "policy evaluation" + "audit log persistence".

---

### AC-4: Policy decisions are persisted and queryable

- `GET /policy/decisions` returns a non-empty array after at least one `POST /policy/evaluate`
- Records survive within a single daemon process lifetime (no in-memory-only store for decisions)

**Verified by:** Integration test "policy decisions persistence".

---

### AC-5: Dashboard reflects system state

- Overview tab: displays `state: running`, version, agent count, event count, and subsystem health
- Agents tab: registered agent appears with correct id, name, type, state, and capabilities
- Events tab: `agent.lifecycle.registered` event appears after agent registration
- Audit tab: audit record from policy evaluation appears

**Verified by:** Dashboard tests (mocked API) — renders dashboard, loads status, displays agents, submits register agent form, displays policy decision.

---

### AC-6: Integration tests verify the complete flow

- `pnpm phase1:test` exits `0`
- Test output includes all integration test describes passing (Phase 1.10 suite)
- No test relies on an external network connection

**Verified by:** `pnpm phase1:test` output; all 257 tests green.

---

### AC-7: README explains how to run Phase 1 locally

The root `README.md` must include:

1. Prerequisites (Node ≥ 20, pnpm ≥ 9)
2. Install command (`pnpm install`)
3. Start the daemon (`pnpm phase1:dev`)
4. Start the dashboard (`pnpm --filter dashboard dev`)
5. The 11-step end-to-end flow with exact `curl` commands
6. Run all tests (`pnpm phase1:test`)
7. Project structure overview
8. Troubleshooting: port in use, SQLite not found, CORS error

**Verified by:** README exists; a developer can follow it cold with no prior context.

---

## 7. Data Contracts

### Agent registration request

```typescript
interface RegisterAgentInput {
  id: string;           // non-empty, must be unique
  name: string;         // non-empty, human-readable
  type: "WORKER" | "ORCHESTRATOR" | "OBSERVER" | "GATEWAY";
  capabilities: string[];  // e.g. ["read_status", "write_event"]
  version: string;      // semver string, non-empty
  entrypoint: string;   // file reference, non-empty
}
```

### Policy definition

```typescript
interface Policy {
  id: string;
  agentId: string;
  allowedCapabilities: string[];
  deniedCapabilities: string[];
  requireApprovalCapabilities: string[];
}
```

### Policy evaluation request

```typescript
interface EvaluationRequest {
  agentId: string;
  action: string;
  capability: string;
  resource: string;
  context?: Record<string, unknown>;
  correlationId?: string;
}
```

### Policy decision (response)

```typescript
interface PolicyDecision {
  id: string;
  verdict: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";
  reason: string;
  riskLevel: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  agentId: string;
  evaluatedCapability: string;
  evaluatedResource: string;
  timestamp: number;
  policyId: string | null;
  ruleId: string | null;
}
```

### Audit record

```typescript
interface AuditRecord {
  id: string;
  timestamp: number;
  actor: string;
  action: string;
  resource: string;
  decision: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL" | "INFO";
  reason: string;
  payloadHash: string;    // HMAC-SHA256 of record content
  previousHash: string;   // hash of preceding record (genesis = zeros)
  correlationId: string | null;
  schemaVersion: number;
}
```

---

## 8. HTTP API Surface (Phase 1)

| Method | Path                    | Auth   | Description                            |
|--------|-------------------------|--------|----------------------------------------|
| GET    | `/health`               | none   | Liveness check                         |
| GET    | `/runtime/status`       | none   | Full status with subsystem health      |
| GET    | `/events`               | none   | Recent events from ring buffer         |
| GET    | `/audit`                | none   | Audit records (limit 100)              |
| GET    | `/agents`               | none   | List all registered agents             |
| POST   | `/agents/register`      | none   | Register a new agent                   |
| POST   | `/agents/:id/state`     | none   | Transition agent lifecycle state       |
| POST   | `/policy`               | none   | Add capability policy for an agent     |
| DELETE | `/policy/:agentId`      | none   | Remove policy for an agent             |
| POST   | `/policy/evaluate`      | none   | Evaluate a capability request          |
| GET    | `/policy/decisions`     | none   | Persisted policy decisions (limit 100) |

All endpoints are localhost-only (127.0.0.1). Non-localhost connections receive `403 Forbidden`.

---

## 9. Test Strategy

### Unit / package tests (existing)

Each package has its own `__tests__` directory exercised with `vitest run`. These run in the `node` environment and cover: boot/shutdown, event emission, state machine transitions, policy evaluation logic, audit chain integrity.

### HTTP API tests (existing)

`apps/runtime-daemon/src/__tests__/app.test.ts` — 24 tests via Fastify `inject()`. Covers all 11 routes including validation, error codes, and state machine edge cases. No network socket needed.

### Integration tests (existing)

`apps/runtime-daemon/src/__tests__/integration.test.ts` — 20 tests organised as the 11-step Phase 1 flow. Uses the same full stack wired together with `skipLocalhostCheck: true`. Verifies: boot, subsystem health, agent registration, event emission, policy add, three verdict types, persistence, and all dashboard endpoints.

### Dashboard component tests (existing)

`apps/dashboard/src/__tests__/dashboard.test.tsx` — 19 tests via `@testing-library/react` with mocked API calls. Covers: renders dashboard, loads status, displays agents, submits register agent form, displays policy decision.

### Missing: live smoke test

A script `scripts/smoke.ts` (or `scripts/smoke.sh`) that starts the daemon, waits for `/health`, runs the 11-step curl sequence, and asserts each response. This gives a live sanity check that doesn't depend on vitest. **This is the only gap in Phase 1 test coverage.**

---

## 10. README Requirements

The root `README.md` must exist and contain the following sections (in order):

### 10.1 Header

- Project name: **Menog OS**
- One-line description: a local-first, policy-governed runtime for autonomous agents
- Phase badge: Phase 1 — Local Runtime Core

### 10.2 Prerequisites

```
Node.js >= 20
pnpm   >= 9
```

### 10.3 Install

```bash
pnpm install
```

### 10.4 Start (two terminals)

**Terminal 1 — runtime daemon:**
```bash
pnpm phase1:dev
# Starts Fastify on http://127.0.0.1:7700
```

**Terminal 2 — dashboard:**
```bash
pnpm --filter dashboard dev
# Opens http://localhost:5173
```

### 10.5 Verify with curl (11-step walkthrough)

Exact commands for each step of the E2E flow:

```bash
# Step 2 — runtime is running
curl http://127.0.0.1:7700/health

# Step 3 — event bus has lifecycle events
curl http://127.0.0.1:7700/events

# Step 4-5 — all subsystems healthy
curl http://127.0.0.1:7700/runtime/status

# Step 7 — register an agent
curl -X POST http://127.0.0.1:7700/agents/register \
  -H "Content-Type: application/json" \
  -d '{"id":"my-agent","name":"My Agent","type":"WORKER","capabilities":["read_status"],"version":"1.0.0","entrypoint":"agent.ts"}'

# Step 7 — verify agent appears
curl http://127.0.0.1:7700/agents

# Step 8 — verify registration event
curl http://127.0.0.1:7700/events

# Add a policy
curl -X POST http://127.0.0.1:7700/policy \
  -H "Content-Type: application/json" \
  -d '{"id":"pol-my-agent","agentId":"my-agent","allowedCapabilities":["read_status"],"deniedCapabilities":["write_private"],"requireApprovalCapabilities":["send_external"]}'

# Step 9 — evaluate allowed capability
curl -X POST http://127.0.0.1:7700/policy/evaluate \
  -H "Content-Type: application/json" \
  -d '{"agentId":"my-agent","action":"read","capability":"read_status","resource":"/runtime/status"}'

# Step 9 — evaluate denied capability
curl -X POST http://127.0.0.1:7700/policy/evaluate \
  -H "Content-Type: application/json" \
  -d '{"agentId":"my-agent","action":"write","capability":"write_private","resource":"/private/data"}'

# Step 10 — verify audit record
curl http://127.0.0.1:7700/audit

# Step 10 — verify persisted decisions
curl http://127.0.0.1:7700/policy/decisions
```

### 10.6 Run tests

```bash
pnpm phase1:test     # run all tests (257 total)
pnpm phase1:check    # type-check + test
pnpm phase1:build    # compile all packages
```

### 10.7 Project structure

Brief tree of `packages/` and `apps/` with one-line descriptions.

### 10.8 Architecture diagram

The ASCII diagram from `docs/phase-1-local-runtime-core.md` (dashboard → daemon → runtime-core → packages).

### 10.9 Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `EADDRINUSE :7700` | Another process on the port | `lsof -i :7700` / kill it |
| Dashboard shows "Loading..." forever | Daemon not running | Start `pnpm phase1:dev` first |
| `CORS error` in browser | Dashboard not using Vite proxy | Use `localhost:5173`, not `127.0.0.1:7700` directly |
| `better-sqlite3` native error | Node version mismatch or missing rebuild | `pnpm rebuild better-sqlite3` |
| Tests fail with `Cannot find module` | Packages not installed | `pnpm install` |

---

## 11. Definition of Done

- [ ] `pnpm install` completes with no errors
- [ ] `pnpm phase1:dev` starts daemon; `GET /health` returns `{ ok: true, state: "running" }`
- [ ] `pnpm --filter dashboard dev` opens browser to localhost:5173; Overview tab shows running status
- [ ] All 11 curl steps from §10.5 return expected responses
- [ ] `pnpm phase1:test` exits 0 with all tests passing
- [ ] `pnpm phase1:build` exits 0 with no TypeScript errors
- [ ] Root `README.md` exists and contains all sections from §10
- [ ] No test hits an external network address
- [ ] No package.json lists a dependency that requires a network service at runtime

---

## 12. Implementation Notes

### What already exists

All packages are implemented and passing. 257 tests pass. The integration test covers steps 1–10. The dashboard test covers step 11 (via mocks). The Phase 1 architecture doc is at `docs/phase-1-local-runtime-core.md`.

### What is missing

1. **Root `README.md`** — the most visible gap. A developer cloning the repo has no instructions.
2. **Live smoke script** (`scripts/smoke.ts`) — optional but closes the gap between unit tests and a real running process. Not a hard requirement for Definition of Done.

### Implementation order

1. Write root `README.md` (§10 content) — this is the only blocking task.
2. Optionally write `scripts/smoke.ts` for live verification.
3. Verify `pnpm phase1:test` still exits 0.
4. Mark DoD checklist complete.

### Constraints

- Dashboard Vite proxy is configured in `apps/dashboard/vite.config.ts`: `/api` → `http://127.0.0.1:7700`. The API client in `src/api.ts` calls `/api/*`. Do not break this mapping.
- The daemon must not start on `0.0.0.0` — localhost only (`127.0.0.1`).
- SQLite database file location is the daemon's working directory. The path is not yet configurable; this is a known Phase 1 limitation.
- `AgentType` enum is `WORKER | ORCHESTRATOR | OBSERVER | GATEWAY`. The README must use one of these four.
