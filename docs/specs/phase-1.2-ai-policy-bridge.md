# Spec: AI Runtime Policy Bridge

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `packages/ai-policy-bridge`  
**Entry point:** `packages/ai-policy-bridge/src/index.ts`

---

## 1. Responsibility

The AI Runtime Policy Bridge is the **mandatory gate** between callers and model providers. Every AI call — LLM completion, TTS synthesis, embedding, or vision — must pass through the bridge before any provider is contacted.

The bridge:

1. Validates all seven required fields of every AI call request
2. Translates the request into a `PolicyEngineApi.evaluate()` call against the Phase 1 policy engine
3. Enforces the policy verdict — `ALLOW`, `DENY`, or `REQUIRE_USER_APPROVAL` — before any provider method is invoked
4. Applies a local-only pre-check: requests to non-local providers are denied without consulting the policy engine
5. Applies logging policy post-check: sensitive prompts and responses are redacted in all audit events
6. Writes every decision to the audit ledger via an injectable `AuditLogApi`
7. Emits structured `ai.policy.*` events for every evaluation and outcome
8. Exposes `guardedComplete()` — a single method that evaluates policy then calls `ModelProviderApi.complete()`, atomically from the caller's perspective

The bridge does **not**:

- Choose which provider to call (that is the model router's job; callers pass a resolved `ModelProviderApi`)
- Implement approval UI or approval flow resolution (Phase 2)
- Persist approval state between process restarts
- Call the policy engine for internal health checks or telemetry (only user-facing AI calls are gated)
- Validate that the agent ID exists in the agent registry (the policy engine is authoritative)

---

## 2. Seven Validation Fields

Every `AiCallRequest` carries exactly these fields, each validated before evaluation:

| Field | Type | Role |
|-------|------|------|
| `agentId` | `string` | Identity of the requesting agent; matched against registered policies |
| `modelProvider` | `string` | Name of the resolved provider (e.g. `"prismml-bonsai"`, `"supertonic"`) |
| `taskType` | `AiTaskType` | Semantic task category; used as `action` in the policy evaluation request |
| `dataSensitivity` | `DataSensitivity` | Caller-declared data sensitivity; governs redaction and risk-level context |
| `allowedCapabilities` | `readonly string[]` | Capabilities the agent is presenting for this call; used to derive the evaluated capability |
| `localOnly` | `boolean` | If `true`, non-local providers are blocked before policy evaluation |
| `loggingPolicy` | `LoggingPolicy` | Caller-declared logging constraints; governs prompt/response redaction in audit |

---

## 3. Types

### 3.1 Task type

```typescript
// packages/ai-policy-bridge/src/index.ts

/**
 * Semantic category of the AI task. Maps to the `action` field in
 * PolicyEngineApi.evaluate(). Must match the task types used by the router.
 */
export type AiTaskType =
  | "coding"
  | "summarization"
  | "planning"
  | "classification"
  | "memory_summary"
  | "short_chat"
  | "tts"
  | "transcription"
  | "embedding"
  | "vision";
```

### 3.2 Capability names

```typescript
/**
 * Named AI capability strings. These are the `capability` values checked
 * against agent policies in the policy engine.
 */
export const AI_CAPABILITY = {
  LLM_COMPLETE: "ai.llm.complete",
  TTS_SYNTHESIZE: "ai.tts.synthesize",
  STT_TRANSCRIBE: "ai.stt.transcribe",
  EMBEDDING_CREATE: "ai.embedding.create",
  VISION_ANALYZE: "ai.vision.analyze",
} as const;

export type AiCapabilityName = (typeof AI_CAPABILITY)[keyof typeof AI_CAPABILITY];
```

### 3.3 Data sensitivity and logging policy

```typescript
/**
 * Caller-declared sensitivity of the prompt content.
 * Governs redaction rules and the riskLevel hint passed to the policy engine.
 */
export type DataSensitivity = "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/**
 * Caller-declared logging constraints for this specific call.
 * Both fields default to false when omitted.
 */
export interface LoggingPolicy {
  /** Always redact prompt text from audit events, regardless of sensitivity. */
  redact_prompt: boolean;
  /** Always redact response text from audit events, regardless of sensitivity. */
  redact_response: boolean;
}
```

### 3.4 Core request

```typescript
/**
 * Input to every guarded AI call. All seven fields are required.
 * `completionRequest` carries the actual prompt for LLM calls.
 */
export interface AiCallRequest {
  agentId: string;
  modelProvider: string;
  taskType: AiTaskType;
  dataSensitivity: DataSensitivity;
  allowedCapabilities: readonly string[];
  localOnly: boolean;
  loggingPolicy: LoggingPolicy;

  /** The LLM payload. Required for guardedComplete(); ignored for TTS/embedding calls. */
  completionRequest?: CompletionRequest;

  /** Propagated through all events and the audit record for distributed tracing. */
  correlationId?: string;
}
```

### 3.5 Bridge decision

```typescript
/**
 * Outcome of evaluate(). Produced before any provider is contacted.
 */
export interface AiBridgeDecision {
  /** Verdict from the policy engine (or local-only pre-check). */
  readonly verdict: PolicyVerdict;

  /** The raw PolicyDecision returned by the policy engine; null on local-only denial. */
  readonly policyDecision: PolicyDecision | null;

  /** Derived redaction flags. True means prompt text MUST NOT appear in audit logs. */
  readonly redactPrompt: boolean;

  /** Derived redaction flags. True means response text MUST NOT appear in audit logs. */
  readonly redactResponse: boolean;

  /** Human-readable explanation of the verdict. */
  readonly reason: string;

  /** Unix ms timestamp of the evaluation. */
  readonly timestamp: number;

  /** Echoed from the request for traceability. */
  readonly agentId: string;
  readonly modelProvider: string;
  readonly taskType: AiTaskType;
  readonly capability: AiCapabilityName;
}
```

### 3.6 Audit outcome

```typescript
/**
 * Describes the final outcome of a guarded call; passed to audit().
 */
export interface AiCallOutcome {
  /** "success" → provider responded; "provider_error" → provider threw; "blocked" → never called. */
  result: "success" | "provider_error" | "blocked";
  durationMs: number;
  /** Token usage on success; undefined otherwise. */
  usage?: TokenUsage;
  /** Provider error message on provider_error; undefined otherwise. Redacted if decision.redactResponse. */
  errorMessage?: string;
}
```

### 3.7 Audit log injectable

```typescript
/**
 * Minimal interface for writing audit records.
 * Satisfied by the LocalStoreApi and any test double.
 */
export interface AuditLogApi {
  append(record: AuditRecord): Promise<void>;
}
```

(`AuditRecord` is imported from `@menog-os/shared-types`.)

### 3.8 Local-provider check injectable

```typescript
/**
 * Returns true if the named provider is running locally on this machine.
 * Default implementation: matches known local provider names.
 * Injectable for tests.
 */
export type IsLocalProviderFn = (providerName: string) => boolean;
```

**Default local provider names** (checked with exact string match):

```typescript
export const DEFAULT_LOCAL_PROVIDERS: readonly string[] = [
  "prismml-bonsai",
  "bonsai-mlx",
  "ollama",
  "supertonic",
  "mock-test-provider",
];
```

---

## 4. Error Type

```typescript
export const AiPolicyBridgeErrorCode = {
  /** Policy engine returned DENY. No provider was called. */
  DENIED: "DENIED",
  /** Policy engine returned REQUIRE_USER_APPROVAL. No provider was called. */
  APPROVAL_REQUIRED: "APPROVAL_REQUIRED",
  /** localOnly=true but provider is not in the local-provider list. */
  PROVIDER_NOT_LOCAL: "PROVIDER_NOT_LOCAL",
  /** Missing or invalid field in AiCallRequest. */
  INVALID_REQUEST: "INVALID_REQUEST",
  /** Policy engine threw an unexpected error during evaluation. */
  POLICY_ENGINE_ERROR: "POLICY_ENGINE_ERROR",
} as const;

export type AiPolicyBridgeErrorCode =
  (typeof AiPolicyBridgeErrorCode)[keyof typeof AiPolicyBridgeErrorCode];

export class AiPolicyBridgeError extends Error {
  readonly code: AiPolicyBridgeErrorCode;
  readonly decision?: AiBridgeDecision;

  constructor(
    code: AiPolicyBridgeErrorCode,
    message: string,
    decision?: AiBridgeDecision,
  ) {
    super(`${code}: ${message}`);
    this.name = "AiPolicyBridgeError";
    this.code = code;
    this.decision = decision;
  }
}
```

---

## 5. Bridge API

```typescript
export interface PolicyBridgeApi {
  /**
   * Validate all seven fields. Run local-only pre-check. Evaluate against policy engine.
   * Derive redaction flags. Return AiBridgeDecision.
   * Never calls any model provider.
   * Throws INVALID_REQUEST if any required field fails validation.
   * Never throws for DENY or REQUIRE_USER_APPROVAL — returns the decision instead.
   */
  evaluate(request: AiCallRequest): AiBridgeDecision;

  /**
   * Evaluate then call provider.complete().
   * On ALLOW: calls provider.complete() and returns the response.
   * On DENY: throws AiPolicyBridgeError("DENIED"). Provider is never contacted.
   * On REQUIRE_USER_APPROVAL: throws AiPolicyBridgeError("APPROVAL_REQUIRED").
   *   Provider is never contacted. Emits ai.policy.approval_required event.
   * On provider error after ALLOW: emits ai.policy.call.failed, re-throws the provider error.
   * Always calls audit() before returning or throwing.
   */
  guardedComplete(
    request: AiCallRequest,
    provider: ModelProviderApi,
  ): Promise<CompletionResponse>;

  /**
   * Write an AuditRecord for a completed evaluation+outcome pair.
   * Redacts prompt/response text according to decision.redactPrompt / decision.redactResponse.
   * Fire-and-forget: returned promise is not awaited by the bridge.
   * Safe to call multiple times (e.g., after a retry).
   */
  audit(decision: AiBridgeDecision, outcome: AiCallOutcome): void;
}
```

---

## 6. Evaluation Algorithm

```
evaluate(request):

  1. VALIDATE — throw INVALID_REQUEST if:
       agentId is empty string
       modelProvider is empty string
       taskType is not a valid AiTaskType
       dataSensitivity is not a valid DataSensitivity
       allowedCapabilities is not an array

  2. DERIVE CAPABILITY — pick the AiCapabilityName that matches taskType:
       tts          → AI_CAPABILITY.TTS_SYNTHESIZE
       transcription → AI_CAPABILITY.STT_TRANSCRIBE
       embedding    → AI_CAPABILITY.EMBEDDING_CREATE
       vision       → AI_CAPABILITY.VISION_ANALYZE
       all others   → AI_CAPABILITY.LLM_COMPLETE

  3. LOCAL-ONLY PRE-CHECK — if localOnly === true:
       call isLocalProvider(modelProvider)
       if NOT local → return decision with:
         verdict: "DENY"
         policyDecision: null
         reason: "PROVIDER_NOT_LOCAL: provider is not a local provider"
         redactPrompt: true  (never log what a denied call contained)
         redactResponse: true
       if local → continue to step 4

  4. POLICY EVALUATION — call policyEngine.evaluate({
         agentId,
         action: taskType,
         capability: derivedCapabilityName,
         resource: modelProvider,
         context: {
           dataSensitivity,
           localOnly,
         },
         correlationId,
       })
       If policy engine throws → throw AiPolicyBridgeError("POLICY_ENGINE_ERROR", ..., cause)

  5. DERIVE REDACTION FLAGS:
       redactPrompt =
         dataSensitivity === "HIGH"
         || dataSensitivity === "CRITICAL"
         || loggingPolicy.redact_prompt === true
         || policyDecision.verdict === "DENY"
         || policyDecision.verdict === "REQUIRE_USER_APPROVAL"

       redactResponse =
         dataSensitivity === "HIGH"
         || dataSensitivity === "CRITICAL"
         || loggingPolicy.redact_response === true
         // Note: DENY/APPROVAL never produces a response, so flag is moot
         //       but set to true for safety

  6. EMIT EVENT — ai.policy.evaluated (always)
       + ai.policy.denied          (if verdict === "DENY")
       + ai.policy.approval_required (if verdict === "REQUIRE_USER_APPROVAL")
     All events are fire-and-forget (.catch(() => {})).
     Event payload contains verdict, agentId, modelProvider, taskType,
     capability, riskLevel, reason — NEVER raw prompt text.

  7. RETURN AiBridgeDecision
```

---

## 7. Redaction Rules

Redaction replaces the prompt or response content string with:

```
"[REDACTED: {charCount} chars]"
```

where `{charCount}` is the character length of the original string.

### 7.1 When redactPrompt applies

| Condition | redactPrompt |
|-----------|:---:|
| `dataSensitivity === "HIGH"` | ✓ |
| `dataSensitivity === "CRITICAL"` | ✓ |
| `loggingPolicy.redact_prompt === true` | ✓ |
| `verdict === "DENY"` | ✓ always |
| `verdict === "REQUIRE_USER_APPROVAL"` | ✓ until approved |
| `dataSensitivity === "LOW"` | ✗ |
| `dataSensitivity === "NONE"` | ✗ |

### 7.2 When redactResponse applies

Same sensitivity and logging-policy conditions as `redactPrompt`. Not set for `DENY` (no response was produced; there is nothing to redact).

### 7.3 What is never redacted

- Token counts (`prompt_tokens`, `completion_tokens`, `total_tokens`)
- Duration in milliseconds
- Provider name
- Model ID
- Correlation ID
- Verdict and reason string

---

## 8. Audit Record Format

The bridge builds an `AuditRecord` (from `@menog-os/shared-types`) for every evaluation:

```typescript
{
  id: createId("ai-pol"),
  timestamp: Date.now(),
  actor: request.agentId,
  action: request.taskType,
  resource: request.modelProvider,
  decision: decision.verdict,         // "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL"
  reason: decision.reason,
  correlationId: request.correlationId ?? createCorrelationId(),
  payloadHash: sha256hex(promptContent | "[REDACTED]"),
}
```

`payloadHash`: SHA-256 hex of the raw prompt content when `redactPrompt === false`, or SHA-256 of the literal string `"[REDACTED]"` when `redactPrompt === true`. This keeps the audit chain intact without exposing sensitive content.

**SHA-256 implementation:** injectable `HashFn` (default: `crypto.createHash("sha256").update(s).digest("hex")` from Node.js `crypto`).

---

## 9. Events

All events use `bus.publish(createRuntimeEvent({ ... })).catch(() => {})` — fire-and-forget.

### 9.1 Event taxonomy

```
ai.policy.evaluated          → every call to evaluate() — always emitted
ai.policy.denied             → verdict is DENY (also follows ai.policy.evaluated)
ai.policy.approval_required  → verdict is REQUIRE_USER_APPROVAL
ai.policy.call.completed     → guardedComplete() returned a response
ai.policy.call.failed        → provider threw after ALLOW
```

### 9.2 Payloads

**`ai.policy.evaluated`**
```typescript
{
  agentId: string;
  modelProvider: string;
  taskType: AiTaskType;
  capability: AiCapabilityName;
  verdict: PolicyVerdict;
  riskLevel: string;        // from policyDecision.riskLevel, or "HIGH" for local-only denial
  reason: string;
  redactPrompt: boolean;
  redactResponse: boolean;
  // NO prompt text ever appears in this payload
}
```

**`ai.policy.denied`**
```typescript
{
  agentId: string;
  modelProvider: string;
  capability: AiCapabilityName;
  reason: string;
  riskLevel: string;
}
```

**`ai.policy.approval_required`**
```typescript
{
  agentId: string;
  modelProvider: string;
  capability: AiCapabilityName;
  reason: string;
  // Prompt is NOT included — approval request surfaces via out-of-band channel (Phase 2)
}
```

**`ai.policy.call.completed`**
```typescript
{
  agentId: string;
  modelProvider: string;
  taskType: AiTaskType;
  durationMs: number;
  usage: TokenUsage;
  redactResponse: boolean;
}
```

**`ai.policy.call.failed`**
```typescript
{
  agentId: string;
  modelProvider: string;
  taskType: AiTaskType;
  durationMs: number;
  error: string;   // error message; redacted if decision.redactResponse
}
```

---

## 10. Factory

### 10.1 Options

```typescript
export interface PolicyBridgeOptions {
  /** Policy engine used for capability evaluation. Required. */
  policyEngine: PolicyEngineApi;

  /** Event bus for emitting ai.policy.* events. Optional — suppressed if absent. */
  bus?: EventBusApi;

  /** Audit ledger for writing AuditRecord entries. Optional — skipped if absent. */
  auditLog?: AuditLogApi;

  /**
   * Returns true if the given provider name is local.
   * Defaults to checking against DEFAULT_LOCAL_PROVIDERS.
   */
  isLocalProvider?: IsLocalProviderFn;

  /**
   * Hash function for audit payloadHash.
   * Defaults to Node.js crypto SHA-256.
   */
  hashFn?: HashFn;
}

export type HashFn = (content: string) => string;
```

### 10.2 Factory signature

```typescript
export function createPolicyBridge(options: PolicyBridgeOptions): PolicyBridgeApi;
```

---

## 11. `guardedComplete` Flow

```
guardedComplete(request, provider):

  1. Call evaluate(request) → decision
     If evaluate() throws (INVALID_REQUEST, POLICY_ENGINE_ERROR) → re-throw

  2. If verdict === "DENY":
       call audit(decision, { result: "blocked", durationMs: 0 })
       throw AiPolicyBridgeError("DENIED", decision.reason, decision)

  3. If verdict === "REQUIRE_USER_APPROVAL":
       call audit(decision, { result: "blocked", durationMs: 0 })
       throw AiPolicyBridgeError("APPROVAL_REQUIRED", decision.reason, decision)

  4. // verdict === "ALLOW"
     start = Date.now()
     Try:
       response = await provider.complete(request.completionRequest)
       durationMs = Date.now() - start
       emit ai.policy.call.completed
       call audit(decision, { result: "success", durationMs, usage: response.usage })
       return response
     Catch (providerError):
       durationMs = Date.now() - start
       emit ai.policy.call.failed
       call audit(decision, { result: "provider_error", durationMs, errorMessage })
       re-throw providerError
```

---

## 12. Test Specification

### 12.1 File location

```
packages/ai-policy-bridge/src/__tests__/bridge.test.ts
```

### 12.2 Test helpers

```typescript
function makeBus() {
  return { publish: vi.fn().mockResolvedValue(undefined), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
}

function makeAuditLog() {
  return { append: vi.fn().mockResolvedValue(undefined) };
}

function makeEngine(verdict: PolicyVerdict = "ALLOW"): PolicyEngineApi {
  return {
    name: "policy-engine",
    critical: true,
    boot: vi.fn(),
    shutdown: vi.fn(),
    evaluate: vi.fn().mockReturnValue({
      id: "dec-1",
      verdict,
      policyId: "p1",
      ruleId: null,
      reason: `verdict is ${verdict}`,
      timestamp: Date.now(),
      evaluatedCapability: "ai.llm.complete",
      evaluatedResource: "prismml-bonsai",
      agentId: "agent-1",
      riskLevel: verdict === "ALLOW" ? "LOW" : "HIGH",
    }),
    addPolicy: vi.fn(),
    removePolicy: vi.fn(),
    getPolicy: vi.fn(),
    getRuleCount: vi.fn(),
    getPolicyIds: vi.fn(),
  };
}

function makeProvider(response?: Partial<CompletionResponse>): ModelProviderApi {
  return {
    name: "prismml-bonsai",
    displayName: "PrismML Bonsai",
    kind: "llm",
    priority: 1,
    boot: vi.fn(),
    shutdown: vi.fn(),
    isAvailable: vi.fn().mockResolvedValue(true),
    getHealth: vi.fn(),
    complete: vi.fn().mockResolvedValue({
      id: "resp-1",
      model: "bonsai-4b",
      provider: "prismml-bonsai",
      content: "Hello",
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      finishReason: "stop",
      durationMs: 200,
      ...response,
    }),
  };
}

const BASE_REQUEST: AiCallRequest = {
  agentId: "agent-1",
  modelProvider: "prismml-bonsai",
  taskType: "short_chat",
  dataSensitivity: "NONE",
  allowedCapabilities: ["ai.llm.complete"],
  localOnly: false,
  loggingPolicy: { redact_prompt: false, redact_response: false },
  completionRequest: {
    messages: [{ role: "user", content: "Hello" }],
  },
};
```

### 12.3 Evaluate — validation tests

**`describe("evaluate — validation")`**

| Test | Input | Expected |
|------|-------|----------|
| throws INVALID_REQUEST for empty agentId | `agentId: ""` | `AiPolicyBridgeError("INVALID_REQUEST")` |
| throws INVALID_REQUEST for empty modelProvider | `modelProvider: ""` | `AiPolicyBridgeError("INVALID_REQUEST")` |
| throws INVALID_REQUEST for invalid taskType | `taskType: "dance"` | `AiPolicyBridgeError("INVALID_REQUEST")` |
| throws INVALID_REQUEST for invalid dataSensitivity | `dataSensitivity: "ULTRA"` | `AiPolicyBridgeError("INVALID_REQUEST")` |
| throws INVALID_REQUEST for non-array allowedCapabilities | `allowedCapabilities: null` | `AiPolicyBridgeError("INVALID_REQUEST")` |

### 12.4 Evaluate — capability derivation tests

**`describe("evaluate — capability derivation")`**

| Test | taskType | Expected capability |
|------|----------|---------------------|
| tts → TTS_SYNTHESIZE | `"tts"` | `"ai.tts.synthesize"` |
| transcription → STT_TRANSCRIBE | `"transcription"` | `"ai.stt.transcribe"` |
| embedding → EMBEDDING_CREATE | `"embedding"` | `"ai.embedding.create"` |
| vision → VISION_ANALYZE | `"vision"` | `"ai.vision.analyze"` |
| coding → LLM_COMPLETE | `"coding"` | `"ai.llm.complete"` |
| summarization → LLM_COMPLETE | `"summarization"` | `"ai.llm.complete"` |
| short_chat → LLM_COMPLETE | `"short_chat"` | `"ai.llm.complete"` |

### 12.5 Evaluate — local-only tests

**`describe("evaluate — local-only")`**

| Test | localOnly | provider | isLocal | Expected verdict |
|------|-----------|----------|---------|------------------|
| local provider passes | `true` | `"prismml-bonsai"` | yes | ALLOW (via engine) |
| non-local provider blocked | `true` | `"openai-api"` | no | DENY |
| non-local provider allowed when localOnly=false | `false` | `"openai-api"` | no | ALLOW (via engine) |
| local-only denial has reason containing PROVIDER_NOT_LOCAL | `true` | `"openai-api"` | no | reason includes "PROVIDER_NOT_LOCAL" |
| local-only denial does NOT call policyEngine.evaluate | `true` | `"openai-api"` | no | engine.evaluate not called |
| local-only denial has policyDecision=null | `true` | `"openai-api"` | no | `decision.policyDecision === null` |

### 12.6 Evaluate — policy verdict tests

**`describe("evaluate — policy verdicts")`**

| Test | Engine returns | Expected decision.verdict |
|------|---------------|--------------------------|
| ALLOW verdict is returned | ALLOW | "ALLOW" |
| DENY verdict is returned | DENY | "DENY" |
| REQUIRE_USER_APPROVAL is returned | REQUIRE_USER_APPROVAL | "REQUIRE_USER_APPROVAL" |
| no policy → engine returns DENY → bridge returns DENY | DENY | "DENY" |

### 12.7 Evaluate — redaction tests

**`describe("evaluate — redaction")`**

| Test | Condition | Expected redactPrompt |
|------|-----------|-----------------------|
| NONE sensitivity, no policy override | baseline | `false` |
| LOW sensitivity | `dataSensitivity: "LOW"` | `false` |
| MEDIUM sensitivity | `dataSensitivity: "MEDIUM"` | `false` |
| HIGH sensitivity | `dataSensitivity: "HIGH"` | `true` |
| CRITICAL sensitivity | `dataSensitivity: "CRITICAL"` | `true` |
| loggingPolicy.redact_prompt=true | explicit policy | `true` |
| DENY verdict overrides sensitivity | verdict DENY, sensitivity NONE | `true` |
| REQUIRE_USER_APPROVAL overrides | verdict REQUIRE_USER_APPROVAL, sensitivity NONE | `true` |
| redactResponse independent from redactPrompt | redact_response=true, redact_prompt=false | redactResponse=true, redactPrompt=false |
| DENY sets redactResponse=true | verdict DENY | `redactResponse === true` |

### 12.8 Evaluate — events tests

**`describe("evaluate — events")`**

| Test | Scenario | Expected event type |
|------|----------|---------------------|
| emits ai.policy.evaluated on ALLOW | ALLOW | `"ai.policy.evaluated"` |
| emits ai.policy.evaluated on DENY | DENY | `"ai.policy.evaluated"` |
| emits ai.policy.denied additionally on DENY | DENY | also `"ai.policy.denied"` |
| emits ai.policy.approval_required on REQUIRE_USER_APPROVAL | REQUIRE_USER_APPROVAL | `"ai.policy.approval_required"` |
| event payload never contains raw prompt text | ALLOW | payload has no `messages` or `prompt` field |
| events are fire-and-forget (bus.publish rejection does not throw) | bus.publish rejects | evaluate() still returns normally |

### 12.9 guardedComplete tests

**`describe("guardedComplete")`**

| Test | Scenario | Expected |
|------|----------|----------|
| calls provider.complete on ALLOW | verdict ALLOW | provider.complete called once |
| returns CompletionResponse on ALLOW | verdict ALLOW | response returned from provider |
| throws DENIED on DENY verdict | verdict DENY | `AiPolicyBridgeError("DENIED")` |
| provider never called on DENY | verdict DENY | provider.complete NOT called |
| throws APPROVAL_REQUIRED on REQUIRE_USER_APPROVAL | verdict REQUIRE_USER_APPROVAL | `AiPolicyBridgeError("APPROVAL_REQUIRED")` |
| provider never called on REQUIRE_USER_APPROVAL | verdict REQUIRE_USER_APPROVAL | provider.complete NOT called |
| re-throws provider error after ALLOW | provider throws | original error propagated |
| emits ai.policy.call.completed on success | ALLOW + success | event type `"ai.policy.call.completed"` |
| emits ai.policy.call.failed on provider error | ALLOW + provider throws | event type `"ai.policy.call.failed"` |
| DENIED error carries decision on thrown error | verdict DENY | `error.decision` is AiBridgeDecision |
| APPROVAL_REQUIRED error carries decision | verdict REQUIRE_USER_APPROVAL | `error.decision` is AiBridgeDecision |
| audit called on ALLOW success | ALLOW + success | auditLog.append called |
| audit called on DENY (blocked) | verdict DENY | auditLog.append called |
| audit called on REQUIRE_USER_APPROVAL (blocked) | verdict REQUIRE_USER_APPROVAL | auditLog.append called |
| audit called on provider error | ALLOW + provider throws | auditLog.append called |

### 12.10 Audit tests

**`describe("audit")`**

| Test | Condition | Expected |
|------|-----------|----------|
| audit record actor equals agentId | any ALLOW | `record.actor === "agent-1"` |
| audit record action equals taskType | any ALLOW | `record.action === "short_chat"` |
| audit record resource equals modelProvider | any ALLOW | `record.resource === "prismml-bonsai"` |
| audit record decision equals verdict | any | `record.decision === decision.verdict` |
| audit record has correlationId | any | `record.correlationId` is non-empty |
| audit record has payloadHash | any | `record.payloadHash` is non-empty string |
| payloadHash is different for redacted vs non-redacted | compare | hashes differ |
| prompt NOT redacted in audit for LOW sensitivity ALLOW | dataSensitivity: "LOW" | payloadHash of actual prompt |
| prompt IS redacted in audit for HIGH sensitivity | dataSensitivity: "HIGH" | payloadHash of "[REDACTED]" |
| prompt IS redacted in audit for DENY | verdict DENY | payloadHash of "[REDACTED]" |
| audit is fire-and-forget (auditLog.append rejection does not throw) | append rejects | no throw |

### 12.11 Policy engine error tests

**`describe("policy engine error handling")`**

| Test | Scenario | Expected |
|------|----------|----------|
| wraps engine throw in AiPolicyBridgeError | engine.evaluate throws | `AiPolicyBridgeError("POLICY_ENGINE_ERROR")` |
| POLICY_ENGINE_ERROR cause is original error | engine throws Error("internal") | error.cause is original |

### 12.12 Required test count

Target: **≥ 60 tests** in this file. All pass with `pnpm vitest run packages/ai-policy-bridge`.

---

## 13. Implementation Checklist

```
packages/ai-policy-bridge/package.json
  [ ] name: "@menog-os/ai-policy-bridge"
  [ ] dependencies: @menog-os/ai-provider, @menog-os/policy-engine,
                    @menog-os/event-bus, @menog-os/shared-types
  [ ] type: "module"

packages/ai-policy-bridge/tsconfig.json
  [ ] extends ../../tsconfig.base.json
  [ ] references shared-types, event-bus, policy-engine, ai-provider

packages/ai-policy-bridge/src/index.ts
  [ ] AiTaskType union type (10 values)
  [ ] AI_CAPABILITY constant + AiCapabilityName type
  [ ] DataSensitivity type (5 values)
  [ ] LoggingPolicy interface
  [ ] AiCallRequest interface (7 required fields + completionRequest, correlationId)
  [ ] AiBridgeDecision interface
  [ ] AiCallOutcome interface
  [ ] AuditLogApi interface
  [ ] IsLocalProviderFn type
  [ ] DEFAULT_LOCAL_PROVIDERS constant (5 entries)
  [ ] HashFn type
  [ ] AiPolicyBridgeErrorCode constant + type (5 codes)
  [ ] AiPolicyBridgeError class (carries optional decision)
  [ ] PolicyBridgeApi interface
  [ ] PolicyBridgeOptions interface
  [ ] createPolicyBridge() factory
  [ ] deriveCapability() helper (taskType → AiCapabilityName)
  [ ] deriveRedactionFlags() helper
  [ ] buildAuditRecord() helper
  [ ] defaultHashFn (Node.js crypto SHA-256)
  [ ] defaultIsLocalProvider (checks DEFAULT_LOCAL_PROVIDERS)
  [ ] evaluate() — 7-step algorithm
  [ ] guardedComplete() — 4-step flow
  [ ] audit() — fire-and-forget auditLog.append

packages/ai-policy-bridge/src/__tests__/bridge.test.ts
  [ ] validation: 5+ tests
  [ ] capability derivation: 7+ tests
  [ ] local-only: 6+ tests
  [ ] policy verdicts: 4+ tests
  [ ] redaction: 10+ tests
  [ ] events: 6+ tests
  [ ] guardedComplete: 14+ tests
  [ ] audit: 11+ tests
  [ ] engine error handling: 2+ tests
```

---

## 14. Definition of Done

- [ ] `evaluate()` returns `AiBridgeDecision` for all three verdicts
- [ ] `evaluate()` performs the local-only pre-check before calling the policy engine
- [ ] `evaluate()` never passes raw prompt text to any event payload
- [ ] `guardedComplete()` calls `provider.complete()` if and only if verdict is `ALLOW`
- [ ] Denied calls throw `AiPolicyBridgeError("DENIED")` with the decision attached
- [ ] `REQUIRE_USER_APPROVAL` calls throw without touching the provider
- [ ] `redactPrompt` is `true` for `HIGH` and `CRITICAL` sensitivity
- [ ] `redactPrompt` is `true` for any `DENY` verdict, regardless of sensitivity
- [ ] `redactPrompt` is `false` for `LOW` and `NONE` sensitivity on `ALLOW`
- [ ] Audit records use SHA-256 of `"[REDACTED]"` when prompt is redacted
- [ ] All `bus.publish()` calls are fire-and-forget — a rejecting bus never causes `evaluate()` or `guardedComplete()` to throw
- [ ] `auditLog.append()` is called for every guarded outcome (allow, deny, approval, provider error)
- [ ] `pnpm vitest run packages/ai-policy-bridge` exits 0 with ≥ 60 tests passing
- [ ] Root `tsconfig.json` references `packages/ai-policy-bridge`
- [ ] `vitest.config.ts` resolves `@menog-os/ai-policy-bridge` alias
