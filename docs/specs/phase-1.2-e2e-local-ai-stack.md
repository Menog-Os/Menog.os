# Spec: Phase 1.2 End-to-End Local AI Stack Flow

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Feature  
**Depends on:** Phase 1 (`phase-1-e2e-local-runtime-slice.md`), `phase-1.2-local-ai-stack.md`

---

## 1. Problem

Phase 1.2 packages are individually specced and tested. Five component specs define `ai-provider`, `model-registry`, `agent-bridge`, `tts-provider`, and `webgpu-inference`. A policy bridge spec defines how AI calls are gated. A dashboard panel spec defines what is displayed.

But there is no single document that defines the **complete running Phase 1.2 system** — what the 10-step flow looks like end-to-end, which observable signal marks each step, how the components are wired together in the daemon, and what a developer must do to run the whole stack locally from scratch.

Without this, a developer picking up the repo cannot:
- trace a request from browser prompt to Bonsai model to Supertonic audio to audit record
- know which external servers to start and in which order
- verify that policy enforcement, prompt redaction, event emission, and dashboard display all work together

---

## 2. Goal

Define and verify one complete, **fully offline**, 10-step AI request flow that a developer can start in four terminal windows and trace from prompt submission to local audio playback without any cloud dependency.

---

## 3. Scope

### In scope

- Runtime daemon started with Phase 1.2 AI stack configured
- Dashboard extended with "AI Runtime" tab
- Full 10-step flow exercised manually and via integration tests
- README additions covering PrismML, Pi Agent SDK, and Supertonic setup
- All Phase 1 acceptance criteria still passing

### Out of scope

- Streaming completions, SSE responses (Phase 2)
- Cloud provider adapters (Phase 2)
- WebGPU inference execution (placeholder only in Phase 1.2)
- Approval-flow UI for `REQUIRE_USER_APPROVAL` verdicts (Phase 2)
- Multi-model routing across more than one simultaneously active LLM provider

---

## 4. End-to-End Flow

The canonical Phase 1.2 flow. Every step maps to an observable signal — HTTP response body, event in the bus, audit record, or dashboard state.

```
Step  Component              Observable signal
───   ────────────────────   ────────────────────────────────────────────────────────────
 1    runtime-daemon         Process starts; GET /health → { ok: true }
                             GET /ai/status → providers array includes prismml-bonsai
                             Events: ai.provider.health.checked for each provider

 2    model-registry         GET /ai/models → 6 Bonsai models with status REGISTERED
                             Events: model.registry.registered × 6 (from BONSAI_CATALOGUE)
                             Router registers prismml-bonsai at priority 1

 3    PrismML health check   GET /ai/status → prismml-bonsai.status === "HEALTHY"
                             Events: ai.provider.health.checked (latencyMs present)
                             If server is down: status === "UNAVAILABLE" (no crash)

 4    Pi bridge session      POST /ai/sessions → { sessionId, status: "IDLE" }
                             Pi bridge has loaded local provider config
                             Events: agent.bridge.session.started

 5    Coding prompt sent     POST /ai/bridge/invoke with coding prompt and agent credentials
                             Request enters policy bridge before any provider is contacted

 6    Policy validation      ai.policy.evaluated event published (ALLOW verdict)
                             GET /ai/policy/decisions → decision record for this call
                             If agent has no registered policy → DENY; provider never called

 7    Provider routing       prismml-bonsai.complete() called (lowest-priority available)
                             Events: ai.provider.call.started then ai.provider.call.completed
                             GET /audit → record with decision "ALLOW", actor = agentId

 8    Response returned      POST /ai/bridge/invoke responds 200 with content string
                             Events: agent.bridge.response
                             Audit record: prompt hash stored (plain if LOW sensitivity,
                             SHA-256 of "[REDACTED]" if HIGH sensitivity)

 9    TTS synthesis          POST /ai/tts/synthesize with response text
                             Supertonic returns audio bytes → .wav written to disk
                             Events: tts.synthesis.completed
                             GET /audit → record with decision "ALLOW", actor = agentId

10    Dashboard              AI Runtime tab: prismml-bonsai card shows HEALTHY
                             AI Events feed: ai.provider.call.completed visible
                             TTS Events feed: tts.synthesis.completed visible
                             AI Policy Decisions: ALLOW record for step 6 visible
                             Audit tab: records from steps 7 and 9 visible
```

---

## 5. Component Responsibilities in Phase 1.2

### `packages/ai-provider` + `packages/ai-policy-bridge`

The policy bridge sits between callers and the model router. Every call through `guardedComplete()` is evaluated against the Phase 1 policy engine before `ModelProviderApi.complete()` is called. On `DENY`, the provider is never contacted and an audit record is written immediately. On `ALLOW`, the provider call proceeds and both events and audit records are written on completion.

The router selects the provider with the lowest priority value that returns `isAvailable() === true`. In Phase 1.2, `prismml-bonsai` at priority 1 is always the first candidate.

### `packages/model-registry`

Populated at daemon boot from `BONSAI_CATALOGUE` (6 entries). Tracks path availability via `checkAvailability()`. The registry does not start inference servers — it only records what exists on disk.

### `packages/agent-bridge`

Accepts session-oriented `PiPromptRequest` structs and translates them to `CompletionRequest`. Each session is bound to one provider and one model ID. Session state (IDLE → ACTIVE → IDLE) is tracked in memory.

### `packages/tts-provider`

Accepts a plain-text string, sends it to the local Supertonic server, and writes the returned audio bytes to disk. The `audioWriter` is injectable in tests. In production, audio is written to the daemon's configured output directory.

### `packages/webgpu-inference`

Registers as a provider at priority 99 with `isPlaceholder: true`. The router's `phase2_placeholder` filter always excludes it from routing. `isAvailable()` always returns `false`. Its presence in the registry is for dashboard display only.

### `apps/runtime-daemon`

Wires all Phase 1.2 components at boot. `AppOptions.aiRuntime` is optional — existing Phase 1 tests pass `AppOptions` without it. Phase 1.2 integration tests pass it with mock providers.

### `apps/dashboard`

The "AI Runtime" sixth tab fetches from six new `/ai/*` endpoints. Payload values in the events feed are never rendered — only key names are shown (`{ verdict, agentId, capability }`). This is the primary privacy guarantee in the UI layer.

---

## 6. Acceptance Criteria

### AC-1: Complete local AI flow works without cloud dependency

- All daemon routes under `/ai/*` respond without any outbound connection to `*.openai.com`, `*.anthropic.com`, or any other cloud host
- `GET /ai/status` returns `200` with providers list populated from local adapters only
- `POST /ai/bridge/invoke` completes a round-trip against a local (or mock) PrismML endpoint
- `pnpm phase1.2:dev` starts the daemon; no external network call is made during boot

**Verified by:** Integration test "Phase 1.2 E2E — full flow" using mock adapters with zero real HTTP calls.

---

### AC-2: Bonsai is the default provider

- On daemon boot, `prismml-bonsai` adapter is registered with priority 1
- `GET /ai/status` → `activeProvider.name === "prismml-bonsai"` when it is healthy
- When PrismML is unavailable, the next available provider (priority 10 Ollama, if registered) becomes active
- When no provider is available, `GET /ai/status` → `activeProvider === null`
- `POST /ai/bridge/invoke` → `response.providerUsed === "prismml-bonsai"` in normal operation

**Verified by:** Integration test registering mock `prismml-bonsai` provider at priority 1 and asserting `providerUsed` in response.

---

### AC-3: Pi Agent SDK controls the agent session

- `POST /ai/sessions` creates a session with status `IDLE` and returns `sessionId`
- `POST /ai/bridge/invoke` uses the session's bound provider; session transitions to `ACTIVE` during the call
- Session returns to `IDLE` after a successful call; transitions to `ERROR` on provider failure
- Terminating a session via `DELETE /ai/sessions/:id` prevents further calls on that session
- Events `agent.bridge.session.started` and `agent.bridge.response` appear in `GET /events`

**Verified by:** Integration test "Phase 1.2 E2E — Pi bridge session lifecycle".

---

### AC-4: Supertonic TTS produces local audio

- `POST /ai/tts/synthesize` with a non-empty text string returns `200` with `audioPath` field
- The audio file exists on disk at the returned path (integration test with injected `audioWriter`)
- Event `tts.synthesis.completed` appears in `GET /events` after synthesis
- `tts.synthesis.completed` audit record appears in `GET /audit`
- When Supertonic is unavailable: `POST /ai/tts/synthesize` returns `503` with `{ code: "PROVIDER_UNAVAILABLE" }`; no audio file is written

**Verified by:** Integration test with a mock `audioWriter` and mock HTTP fetch for Supertonic.

---

### AC-5: Policy engine blocks unauthorized AI calls

**Scenario A — no policy registered for agent:**
- `POST /ai/bridge/invoke` with an `agentId` that has no registered policy
- Policy engine returns DENY (`"no matching policy rule"`)
- `POST /ai/bridge/invoke` returns `403` with `{ code: "DENIED", reason: "..." }`
- `provider.complete()` is never called (verified via mock call count = 0)
- `ai.policy.denied` event appears in `GET /events`
- DENY record appears in `GET /ai/policy/decisions`

**Scenario B — local-only policy, non-local provider requested:**
- Agent policy has `localOnly: true`
- `POST /ai/bridge/invoke` with `modelProvider: "openai-api"` (not in DEFAULT_LOCAL_PROVIDERS)
- Bridge returns `403` with `{ code: "PROVIDER_NOT_LOCAL" }`
- Policy engine `evaluate()` is never called (local-only pre-check fires first)

**Scenario C — capability explicitly denied:**
- Agent policy has `deniedCapabilities: ["ai.llm.complete"]`
- `POST /ai/bridge/invoke` with a coding prompt
- Returns `403` with `{ code: "DENIED", reason: "capability ai.llm.complete is explicitly denied" }`

**Verified by:** Integration tests "policy — no policy", "policy — local-only block", "policy — capability denied".

---

### AC-6: Private prompt content is redacted from dashboard by default

**Redaction in audit:**
- When `dataSensitivity === "HIGH"` on `POST /ai/bridge/invoke`, the audit record's `payloadHash` is SHA-256 of `"[REDACTED]"`, not of the actual prompt
- `GET /audit` never exposes raw prompt text in any field; the `reason` field contains only the verdict explanation

**Redaction in events:**
- `ai.provider.call.started`, `ai.provider.call.completed`, and all `ai.policy.*` events have no field whose value is raw prompt text
- Events carry only metadata: `agentId`, `modelProvider`, `taskType`, `verdict`, `usage`, `durationMs`, `capability`

**Redaction in dashboard:**
- The "Recent Events" feed in the AI Runtime tab renders only `Object.keys(payload)` — never `JSON.stringify(payload)`; no field value is rendered regardless of content
- The AI Policy Decisions table shows verdict, agent, provider, capability, and a `redacted` boolean flag — not the reason string (reason is in a tooltip only)
- `GET /ai/policy/decisions` returns `redacted: true` for any decision where the prompt was redacted server-side

**Verified by:** Integration test asserting `payloadHash` equality for HIGH-sensitivity calls; dashboard test asserting raw values do not appear in event feed.

---

### AC-7: Integration tests verify the full Phase 1.2 flow

- New file `apps/runtime-daemon/src/__tests__/integration-ai.test.ts` exists and passes
- All tests use mock implementations of `ModelProviderApi`, `TtsProviderApi`, `AgentBridgeApi`, `CheckFsFn`, `AudioWriterFn`, and `GpuDetectorFn` — no real server is contacted
- Tests cover: steps 1–9 of the E2E flow; AC-2 through AC-6; edge cases (provider down, fallback, no policy, redaction)
- `pnpm phase1.2:test` exits 0 with all tests passing (Phase 1 tests + Phase 1.2 tests)
- No test makes a real network call

---

### AC-8: README explains local PrismML, Pi SDK, and Supertonic setup

The root `README.md` gains a **Phase 1.2 — Local AI Stack** section that covers:
1. Phase 1.2 prerequisites (additional to Phase 1)
2. Starting PrismML / llama.cpp locally
3. Starting the Supertonic TTS server locally
4. Starting the Pi Agent SDK locally (optional)
5. Environment variables for all three services
6. The 10-step curl walkthrough
7. Troubleshooting: each server down, port conflicts, audio not playing

---

## 7. Integration Test File

### 7.1 Location

```
apps/runtime-daemon/src/__tests__/integration-ai.test.ts
```

### 7.2 Test helpers

```typescript
function makeMockProvider(
  name = "prismml-bonsai",
  priority = 1,
  available = true,
): ModelProviderApi {
  return {
    name,
    displayName: name,
    kind: "llm",
    priority,
    boot: vi.fn().mockResolvedValue(undefined),
    shutdown: vi.fn().mockResolvedValue(undefined),
    isAvailable: vi.fn().mockResolvedValue(available),
    getHealth: vi.fn().mockReturnValue({ status: available ? "HEALTHY" : "UNAVAILABLE", latencyMs: 42 }),
    complete: vi.fn().mockResolvedValue({
      id: "resp-1",
      model: "bonsai-4b",
      provider: name,
      content: "The answer is 42.",
      usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      finishReason: "stop",
      durationMs: 180,
    }),
  };
}

function makeMockTts(available = true): TtsProviderApi {
  return {
    name: "supertonic",
    displayName: "Supertonic TTS",
    priority: 1,
    boot: vi.fn(),
    shutdown: vi.fn(),
    isAvailable: vi.fn().mockResolvedValue(available),
    getHealth: vi.fn().mockReturnValue({ status: available ? "HEALTHY" : "UNAVAILABLE" }),
    synthesize: vi.fn().mockResolvedValue({
      id: "tts-1",
      provider: "supertonic",
      audioPath: "/tmp/tts-output/tts-1.wav",
      format: "wav",
      durationMs: 1200,
      characters: 17,
    }),
    listVoices: vi.fn().mockResolvedValue([]),
  };
}
```

### 7.3 Test scenarios

**`describe("Phase 1.2 E2E — full flow")`**

| Test | Steps covered | Expected |
|------|--------------|----------|
| daemon boots with AI runtime | 1 | `GET /health` → `{ ok: true }`; `GET /ai/status` → `providers` non-empty |
| model registry populated from catalogue | 2 | `GET /ai/models` → length 6 |
| active provider is prismml-bonsai | 2–3 | `GET /ai/status` → `activeProvider.name === "prismml-bonsai"` |
| bridge session created | 4 | `POST /ai/sessions` → `{ sessionId, status: "IDLE" }` |
| coding prompt returns response | 5–8 | `POST /ai/bridge/invoke` → `200`, `content` present |
| provider.complete called once | 7 | mock `complete` call count = 1 |
| ai.provider.call.completed event emitted | 7 | `GET /events` contains event of that type |
| audit record written after ALLOW | 8 | `GET /audit` → record with `decision: "ALLOW"` |
| TTS synthesis returns audio path | 9 | `POST /ai/tts/synthesize` → `{ audioPath }` |
| tts.synthesis.completed event emitted | 9 | `GET /events` contains `tts.synthesis.completed` |
| TTS audit record written | 9 | `GET /audit` → record with `actor === agentId` and TTS resource |
| dashboard endpoints return AI data | 10 | `GET /ai/events`, `GET /ai/policy/decisions` both return arrays |

**`describe("Phase 1.2 E2E — policy enforcement")`**

| Test | Expected |
|------|----------|
| no policy → DENY → 403 | `POST /ai/bridge/invoke` with unregistered agentId → 403 |
| no policy → provider never called | `complete` call count = 0 |
| no policy → ai.policy.denied event | event in bus |
| DENY → audit record written | `GET /audit` has DENY record |
| allowed capability → ALLOW → 200 | with policy registered → 200 |
| denied capability → DENY → 403 | `deniedCapabilities: ["ai.llm.complete"]` → 403 |
| local-only + non-local provider → 403 | `localOnly: true` + `modelProvider: "openai-api"` → 403 |
| local-only + local provider → 200 | `localOnly: true` + `modelProvider: "prismml-bonsai"` → 200 |

**`describe("Phase 1.2 E2E — prompt redaction")`**

| Test | Condition | Expected |
|------|-----------|----------|
| LOW sensitivity → plain payloadHash | `dataSensitivity: "LOW"` | hash ≠ sha256("[REDACTED]") |
| HIGH sensitivity → redacted payloadHash | `dataSensitivity: "HIGH"` | hash === sha256("[REDACTED]") |
| DENY → redacted regardless of sensitivity | DENY + NONE sensitivity | hash === sha256("[REDACTED]") |
| audit reason never contains prompt text | any sensitivity | `reason` has no message content |
| events never contain prompt text | `ai.provider.call.started` payload | no `messages` or `content` value field |

**`describe("Phase 1.2 E2E — provider fallback")`**

| Test | Expected |
|------|----------|
| PrismML down → no fallback registered → 503 | `POST /ai/bridge/invoke` → 503 `NO_PROVIDER_AVAILABLE` |
| PrismML down + Ollama registered → routes to Ollama | response `providerUsed === "ollama"` |
| Ollama down + PrismML down → 503 | 503 |
| provider recovers → next call succeeds | mock flips `isAvailable` → second call → 200 |

**`describe("Phase 1.2 E2E — TTS")`**

| Test | Expected |
|------|----------|
| TTS unavailable → 503 | `POST /ai/tts/synthesize` with unavailable TTS → 503 |
| TTS success → audio path in response | `audioPath` is non-empty string |
| TTS success → audioWriter called with bytes | injected `audioWriter` mock called once |
| TTS audit written | `GET /audit` has TTS record |
| TTS events → tts.synthesis.completed | `GET /ai/tts/events` contains event |

**`describe("Phase 1.2 E2E — /ai/* routes without AI runtime")`**

| Test | Expected |
|------|----------|
| GET /ai/status with no aiRuntime → 503 | `{ error: "AI runtime not configured" }` |
| POST /ai/bridge/invoke with no aiRuntime → 503 | same pattern |
| POST /ai/tts/synthesize with no aiRuntime → 503 | same pattern |
| Phase 1 routes unaffected | `GET /health`, `GET /agents` still return 200 |

### 7.4 Required test count

Target: **≥ 40 tests** in `integration-ai.test.ts`. All pass without external servers.

---

## 8. HTTP API Surface (Phase 1.2 additions)

All routes are added to `apps/runtime-daemon/src/app.ts`. Existing Phase 1 routes are unchanged.

| Method | Path | Body / Params | Response |
|--------|------|---------------|----------|
| `GET` | `/ai/status` | — | `AiRuntimeStatus` |
| `GET` | `/ai/models` | — | `BonsaiModelEntry[]` |
| `GET` | `/ai/sessions` | — | `PiSession[]` |
| `POST` | `/ai/sessions` | `{ agentId, modelProvider }` | `PiSession` |
| `DELETE` | `/ai/sessions/:id` | — | `{ terminated: true }` |
| `POST` | `/ai/bridge/invoke` | `AiBridgeInvokeRequest` | `AiBridgeInvokeResponse` |
| `POST` | `/ai/tts/synthesize` | `TtsSynthesizeRequest` | `TtsSynthesizeResponse` |
| `GET` | `/ai/tts/voices` | — | `VoiceEntry[]` |
| `GET` | `/ai/events` | — | `AiEvent[]` (prefix `ai.`) |
| `GET` | `/ai/tts/events` | — | `AiEvent[]` (prefix `tts.`) |
| `GET` | `/ai/policy/decisions` | — | `AiPolicyDecision[]` |

### Request/response shapes

**`POST /ai/sessions`**
```json
{ "agentId": "coding-agent", "modelProvider": "prismml-bonsai" }
```
Response: `{ "sessionId": "sess_abc123", "status": "IDLE", "createdAt": 1716000000000 }`

**`POST /ai/bridge/invoke`**
```json
{
  "sessionId": "sess_abc123",
  "agentId": "coding-agent",
  "modelProvider": "prismml-bonsai",
  "taskType": "coding",
  "dataSensitivity": "LOW",
  "localOnly": true,
  "loggingPolicy": { "redact_prompt": false, "redact_response": false },
  "prompt": "Write a TypeScript function that sums an array.",
  "correlationId": "cor_xyz789"
}
```
Response:
```json
{
  "sessionId": "sess_abc123",
  "content": "function sum(nums: number[]): number { return nums.reduce((a, b) => a + b, 0); }",
  "providerUsed": "prismml-bonsai",
  "modelUsed": "bonsai-4b",
  "usage": { "promptTokens": 18, "completionTokens": 22, "totalTokens": 40 },
  "durationMs": 620,
  "verdict": "ALLOW",
  "redacted": false
}
```
On DENY:
```json
{ "error": "Capability denied by policy", "code": "DENIED", "reason": "capability ai.llm.complete is not listed in agent policy" }
```

**`POST /ai/tts/synthesize`**
```json
{
  "agentId": "coding-agent",
  "text": "function sum returns the sum of an array.",
  "voice": "af_sky",
  "dataSensitivity": "NONE",
  "loggingPolicy": { "redact_prompt": false, "redact_response": false }
}
```
Response:
```json
{
  "id": "tts_abc123",
  "provider": "supertonic",
  "audioPath": "/tmp/menog-os-audio/tts_abc123.wav",
  "format": "wav",
  "durationMs": 1840,
  "characters": 41
}
```

---

## 9. Data Contracts

### AI bridge invoke request

```typescript
interface AiBridgeInvokeRequest {
  sessionId?: string;          // optional; created on-demand if absent
  agentId: string;             // must match a registered policy
  modelProvider: string;       // "prismml-bonsai" | "ollama" | ...
  taskType: AiTaskType;        // "coding" | "short_chat" | "summarization" | ...
  dataSensitivity: DataSensitivity; // "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"
  localOnly: boolean;          // true blocks non-local providers at bridge level
  loggingPolicy: LoggingPolicy;
  prompt: string;              // user's prompt text; redacted in logs if sensitivity >= HIGH
  systemPrompt?: string;       // optional system context
  correlationId?: string;
}
```

### AI bridge invoke response

```typescript
interface AiBridgeInvokeResponse {
  sessionId: string;
  content: string;             // model's response text
  providerUsed: string;
  modelUsed: string;
  usage: TokenUsage;
  durationMs: number;
  verdict: "ALLOW";            // always ALLOW in success path
  redacted: boolean;           // true if prompt was redacted in audit
}
```

### TTS synthesize request

```typescript
interface TtsSynthesizeRequest {
  agentId: string;
  text: string;                // max 10,000 chars
  voice?: string;              // default from Supertonic config
  speed?: number;              // 0.5–2.0, default 1.0
  format?: "wav" | "mp3";     // default "wav"
  dataSensitivity?: DataSensitivity; // default "NONE"
  loggingPolicy?: LoggingPolicy;
}
```

### TTS synthesize response

```typescript
interface TtsSynthesizeResponse {
  id: string;
  provider: string;
  audioPath: string;           // absolute path to the written audio file
  format: "wav" | "mp3";
  durationMs: number;          // audio playback duration
  characters: number;          // character count of the synthesized text
}
```

---

## 10. README Additions

### 10.1 Phase 1.2 prerequisites section

Add after the Phase 1 prerequisites block:

```markdown
### Phase 1.2 — Local AI Stack (optional external servers)

Phase 1.2 adds a local AI layer. The daemon starts and serves all routes without these
servers — they show as UNAVAILABLE in the AI Runtime tab until started.

#### PrismML / llama.cpp (LLM server)

Download a Bonsai GGUF model and start llama.cpp's HTTP server:

```bash
# Download model (example — adjust path to your model file)
# Source: https://prismml.ai/models/bonsai
./llama-server \
  -m models/bonsai-4b-q4_k_m.gguf \
  --host 127.0.0.1 \
  --port 8080 \
  --ctx-size 8192
```

Set the env var (or leave at default):
```bash
export MENOG_OS_PRISMML_URL=http://127.0.0.1:8080
```

#### Supertonic TTS server

```bash
# Install and start Supertonic
# Source: https://supertonic.ai/docs/setup
supertonic serve --host 127.0.0.1 --port 8880
```

Set the env var:
```bash
export MENOG_OS_SUPERTONIC_URL=http://127.0.0.1:8880
```

#### Pi Agent SDK (optional)

```bash
# Source: https://pi.ai/sdk/docs/server
pi-sdk serve --host 127.0.0.1 --port 9000
```

Set the env var:
```bash
export MENOG_OS_PI_AGENT_ENDPOINT=http://127.0.0.1:9000
```
```

### 10.2 Phase 1.2 curl walkthrough (10 steps)

```bash
# Step 1 — runtime with AI layer is running
curl http://127.0.0.1:7700/health
curl http://127.0.0.1:7700/ai/status

# Step 2 — Bonsai model registry
curl http://127.0.0.1:7700/ai/models

# Step 3 — PrismML health
curl http://127.0.0.1:7700/ai/status | jq '.activeProvider'

# Step 4 — Create Pi bridge session
curl -X POST http://127.0.0.1:7700/ai/sessions \
  -H "Content-Type: application/json" \
  -d '{"agentId":"coding-agent","modelProvider":"prismml-bonsai"}'

# Step 5+6+7+8 — Add policy then send coding prompt (replace SESSION_ID)
curl -X POST http://127.0.0.1:7700/policy \
  -H "Content-Type: application/json" \
  -d '{"id":"pol-coding","agentId":"coding-agent","allowedCapabilities":["ai.llm.complete"],"deniedCapabilities":[],"requireApprovalCapabilities":[]}'

curl -X POST http://127.0.0.1:7700/ai/bridge/invoke \
  -H "Content-Type: application/json" \
  -d '{
    "agentId": "coding-agent",
    "modelProvider": "prismml-bonsai",
    "taskType": "coding",
    "dataSensitivity": "LOW",
    "localOnly": true,
    "loggingPolicy": {"redact_prompt": false, "redact_response": false},
    "prompt": "Write a TypeScript function that returns the sum of an array."
  }'

# Verify policy decision recorded
curl http://127.0.0.1:7700/ai/policy/decisions

# Verify audit record written
curl http://127.0.0.1:7700/audit

# Step 9 — TTS synthesis (replace TEXT with model response)
curl -X POST http://127.0.0.1:7700/ai/tts/synthesize \
  -H "Content-Type: application/json" \
  -d '{"agentId":"coding-agent","text":"function sum returns the sum of all numbers in an array."}'

# Verify TTS event and audit
curl http://127.0.0.1:7700/ai/tts/events
curl http://127.0.0.1:7700/audit

# Step 10 — Dashboard (open browser)
# http://localhost:5173 → click "AI Runtime" tab
```

### 10.3 Phase 1.2 troubleshooting additions

| Symptom | Cause | Fix |
|---------|-------|-----|
| `activeProvider: null` in `/ai/status` | PrismML server not running | Start llama-server on port 8080 |
| `POST /ai/bridge/invoke` → 403 DENIED | No policy registered for agentId | `POST /policy` with `allowedCapabilities: ["ai.llm.complete"]` |
| `POST /ai/tts/synthesize` → 503 | Supertonic not running | Start Supertonic on port 8880 |
| Audio file not found on disk | Output directory not writable | Check `MENOG_OS_AUDIO_OUTPUT_DIR` env var |
| `prismml-bonsai` shows UNAVAILABLE | llama-server port mismatch | Check `MENOG_OS_PRISMML_URL` env var |
| AI Runtime tab shows empty | All providers UNAVAILABLE | Start at least one external server |
| `ECONNREFUSED 8080` in logs | PrismML not started | Normal on cold start — start llama-server |
| Events feed shows `{ }` keys | Empty payload from event | Correct — payloads are metadata-only |

---

## 11. Environment Variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `MENOG_OS_PRISMML_URL` | `http://127.0.0.1:8080/v1` | PrismML / llama.cpp base URL |
| `MENOG_OS_SUPERTONIC_URL` | `http://127.0.0.1:8880/v1` | Supertonic TTS base URL |
| `MENOG_OS_PI_AGENT_ENDPOINT` | `http://127.0.0.1:9000` | Pi Agent SDK server |
| `MENOG_OS_AI_HEALTH_INTERVAL_MS` | `30000` | Health check interval |
| `MENOG_OS_AUDIO_OUTPUT_DIR` | `./audio-output` | TTS audio file destination |
| `MENOG_OS_DEFAULT_TTS_VOICE` | `af_sky` | Default Supertonic voice ID |
| `MENOG_OS_ENABLE_POLICY_BRIDGE` | `true` | Disable for testing (allows all AI calls) |

---

## 12. Test Strategy

### Unit tests (per package — all existing)

Each Phase 1.2 package has its own test suite as specced in the individual component specs:
- `packages/ai-provider` — `prismml.test.ts` (69 tests, passing)
- `packages/model-registry` — `registry.test.ts` (81 tests, passing)
- `packages/agent-bridge` — `bridge.test.ts` (≥ 55 tests)
- `packages/tts-provider` — `supertonic.test.ts` (≥ 50 tests)
- `packages/webgpu-inference` — `webgpu.test.ts` (≥ 45 tests)
- `packages/ai-policy-bridge` — `bridge.test.ts` (≥ 60 tests)

### Integration tests (this spec)

`apps/runtime-daemon/src/__tests__/integration-ai.test.ts` — target ≥ 40 tests

All adapters are mocked. No external server is contacted. The test wires the full daemon (`createApp()`) with mock AI runtime components passed via `AppOptions.aiRuntime`.

### Dashboard component tests (AI Runtime panel)

`apps/dashboard/src/__tests__/ai-runtime.test.tsx` — target ≥ 45 tests (from dashboard panel spec)

All API functions are mocked. No real HTTP calls. Tests cover rendering, section errors, privacy invariants, and refresh.

### Test command additions

```bash
pnpm phase1.2:test    # all tests: phase1 + phase1.2 packages + integration-ai + ai-runtime
pnpm phase1.2:check   # typecheck + test
pnpm phase1.2:build   # compile all packages including phase1.2 additions
```

### What is not covered by automated tests (manual only)

- Real PrismML server generating actual completions
- Real Supertonic TTS audio playback
- Real Pi Agent SDK session management
- End-to-end audio file written to disk by the real server process
- Dashboard audio player working in browser (Phase 1.2 does not include `<audio>` playback — audio path is shown as a string)

---

## 13. Privacy Architecture Summary

The Phase 1.2 privacy model has four layers:

```
Layer 1 — Caller declares sensitivity
  AiBridgeInvokeRequest.dataSensitivity: "HIGH" | "CRITICAL"
  → policy bridge sets redactPrompt = true

Layer 2 — Policy bridge redacts before audit
  AuditRecord.payloadHash = sha256("[REDACTED]")
  → audit chain is intact; prompt never stored in plaintext

Layer 3 — Daemon API never exposes prompt
  GET /ai/policy/decisions payload: { verdict, agentId, capability, ... }
  No request body stored in any response field

Layer 4 — Dashboard renders keys only
  events feed: Object.keys(payload) — no values
  policy decisions: verdict, agent, provider — no reason text by default
```

This means a developer can share a `GET /audit` dump or dashboard screenshot without leaking prompt content, as long as `dataSensitivity` was set correctly by the caller.

---

## 14. Definition of Done

- [ ] `pnpm phase1.2:dev` starts daemon; `GET /health` and `GET /ai/status` both return 200
- [ ] `GET /ai/models` returns 6 Bonsai catalogue entries with status `REGISTERED`
- [ ] `GET /ai/status` → `activeProvider: null` when PrismML is not running (no crash)
- [ ] `POST /ai/sessions` creates a session; `GET /ai/sessions` lists it
- [ ] `POST /ai/bridge/invoke` with a registered policy → 200 with `content` and `providerUsed`
- [ ] `POST /ai/bridge/invoke` with no registered policy → 403 with `code: "DENIED"`
- [ ] `POST /ai/bridge/invoke` with `localOnly: true` + non-local provider → 403 `PROVIDER_NOT_LOCAL`
- [ ] `GET /ai/policy/decisions` → decision record appears after each invocation
- [ ] `GET /audit` → audit record with `decision: "ALLOW"` after successful invocation
- [ ] `GET /audit` → audit record `payloadHash` equals sha256 of `"[REDACTED]"` for HIGH sensitivity
- [ ] `POST /ai/tts/synthesize` → 200 with `audioPath`; `audioWriter` injected mock called
- [ ] `GET /ai/tts/events` → `tts.synthesis.completed` event appears after synthesis
- [ ] All `/ai/*` routes return 503 when `AppOptions.aiRuntime` is absent
- [ ] All Phase 1 tests still pass (`pnpm phase1:test` exits 0)
- [ ] `apps/runtime-daemon/src/__tests__/integration-ai.test.ts` exits 0 with ≥ 40 tests
- [ ] `apps/dashboard/src/__tests__/ai-runtime.test.tsx` exits 0 with ≥ 45 tests
- [ ] Dashboard "AI Runtime" tab renders in browser; provider cards visible
- [ ] Dashboard events feed shows key names only — no payload values in the DOM
- [ ] Root `README.md` has Phase 1.2 section with PrismML, Supertonic, Pi SDK setup instructions
- [ ] `pnpm phase1.2:build` exits 0 with no TypeScript errors
- [ ] No test file imports or contacts `*.openai.com`, `*.anthropic.com`, or any cloud host
