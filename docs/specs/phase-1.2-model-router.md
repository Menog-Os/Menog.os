# Spec: Local Model Provider Router

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `packages/ai-provider`  
**Entry point:** `packages/ai-provider/src/router.ts`  
**Depends on:** `ModelProviderApi` (same package), `CompletionRequest/Response` (same package)

---

## 1. Responsibility

The Model Provider Router is the **single dispatch point** through which all completion requests flow in Phase 1.2. Callers name what they need (task type, memory budget, latency goal, policy constraints) and the router selects the best available provider. No caller should import a concrete adapter directly.

The router:

1. Holds a priority-ordered list of registered `ModelProviderApi` instances, each with routing metadata
2. Filters candidates by policy constraints (allowed/blocked providers, offline requirement)
3. Checks availability of shortlisted candidates (live or cached)
4. Scores each viable candidate across six dimensions and selects the highest scorer
5. Falls back through the candidate list when the top scorer is unavailable
6. Emits one `model.router.decision` event per `select()` call — every routing decision is auditable
7. Exposes a `complete()` convenience method that combines routing + completion in one call
8. Ships five named provider descriptors and one built-in mock provider for testing

The router does **not**:

- Load, start, or stop inference servers
- Persist routing history across restarts
- Cache completion responses
- Implement streaming (Phase 2)
- Perform token-level load balancing across providers

---

## 2. Named Providers

The router ships descriptors for the five supported provider roles. Each descriptor sets the default routing metadata for that role; the actual `ModelProviderApi` instance is injected at registration time.

| Provider ID | Role | Priority | Platform | Offline | Phase |
|-------------|------|----------|----------|---------|-------|
| `prismml-bonsai` | Default LLM via PrismML / llama.cpp | 1 | all | yes | 1.2 |
| `bonsai-mlx` | Apple MLX 1-bit inference | 2 | macOS arm64 only | yes | 1.2 |
| `optional-ollama` | Ollama (optional fallback) | 10 | all | yes (local) | 1.2 |
| `future-webgpu` | WebGPU in-browser inference | 99 | — | — | Phase 2 placeholder |
| `mock-test-provider` | In-process mock for tests | 100 | all | yes | testing only |

**Priority rule:** lower number = preferred. The router sorts candidates by ascending priority before scoring. Priority is a tiebreaker when scores are equal.

---

## 3. Types

### 3.1 Task types

```typescript
// packages/ai-provider/src/router.ts

/**
 * Semantic category of the completion request.
 * Used by the router to match providers with task-specific affinity.
 */
export type ModelTaskType =
  | "coding"          // code generation / completion / explanation
  | "summarization"   // condensing long content
  | "planning"        // multi-step task decomposition, chain-of-thought
  | "classification"  // labelling, intent detection, structured output
  | "memory_summary"  // compressing agent memory into a shorter form
  | "short_chat";     // rapid single-turn conversational exchange
```

### 3.2 Device profile

```typescript
/**
 * Hardware snapshot of the machine running the daemon.
 * Provided by the caller; the router does not probe hardware itself.
 */
export interface DeviceProfile {
  /** Operating system family. */
  platform: "darwin" | "linux" | "windows" | "unknown";
  /** CPU architecture. */
  architecture: "arm64" | "x86_64" | "unknown";
  /** True only on macOS Apple Silicon — enables MLX provider selection. */
  hasAppleSilicon: boolean;
  /** Total system RAM in MB. Used for memory budget checks. */
  totalRamMb: number;
}
```

### 3.3 Routing request

```typescript
/**
 * Routing hint attached to a completion call.
 * All fields are optional — omitting them triggers router defaults.
 */
export interface RoutingRequest {
  /** Semantic task category for affinity scoring. Default: none (no affinity bonus). */
  taskType?: ModelTaskType;

  /**
   * Maximum RAM the selected provider's model may consume, in MB.
   * Providers whose model exceeds this budget are excluded.
   * Default: no limit.
   */
  memoryBudgetMb?: number;

  /**
   * Speed vs quality preference.
   * "low"      → prefer faster/smaller models
   * "balanced" → default
   * "quality"  → prefer larger models, tolerate higher latency
   */
  latencyGoal?: LatencyGoal;

  /**
   * Hardware description for platform-specific routing.
   * If absent, MLX providers are excluded (cannot verify Apple Silicon).
   */
  deviceProfile?: DeviceProfile;

  /**
   * Policy constraints applied before scoring.
   * Constraint violations exclude a provider from the candidate set.
   */
  policyConstraints?: RouterPolicyConstraints;

  /**
   * Preferred provider ID. Router attempts this provider first.
   * Still subject to availability and policy checks.
   * Preference is overridden if the preferred provider is unavailable.
   */
  preferredProviderId?: string;

  /**
   * If true, require a live isAvailable() probe before selection.
   * If false, use the cached health state from the last probe.
   * Default: false (use cached).
   */
  requireLiveAvailabilityCheck?: boolean;
}

export type LatencyGoal = "low" | "balanced" | "quality";

export interface RouterPolicyConstraints {
  /** If set, only providers in this list may be selected. */
  allowedProviders?: string[];
  /** Providers in this list are excluded from selection. */
  blockedProviders?: string[];
  /**
   * If true, providers that require external network access are excluded.
   * All local providers (PrismML, MLX, Ollama, mock) pass this check.
   */
  offlineOnly?: boolean;
}
```

### 3.4 Routing decision

```typescript
/**
 * Full record of a single routing decision.
 * Emitted as the payload of model.router.decision events.
 */
export interface RoutingDecision {
  readonly decisionId: string;             // "rdec_" prefixed UUID
  readonly selectedProviderId: string;
  readonly taskType: ModelTaskType | null;
  readonly latencyGoal: LatencyGoal;
  readonly memoryBudgetMb: number | null;
  /** True when the first-choice provider was skipped and a fallback was used. */
  readonly fallback: boolean;
  /** True when a preferredProviderId was set and was honoured. */
  readonly preferenceHonoured: boolean;
  /** All provider IDs evaluated during this decision. */
  readonly candidatesConsidered: readonly string[];
  /** Providers that were filtered out, with the reason for each. */
  readonly rejectedProviders: readonly RejectedProvider[];
  /** Score table for candidates that passed all filters. */
  readonly scores: readonly ProviderScore[];
  readonly timestamp: number;              // Unix ms
}

export interface RejectedProvider {
  readonly providerId: string;
  readonly reason: RejectionReason;
}

export type RejectionReason =
  | "policy_blocked"          // in policyConstraints.blockedProviders
  | "policy_not_allowed"      // not in policyConstraints.allowedProviders
  | "offline_required"        // requiresNetwork === true but offlineOnly === true
  | "memory_budget_exceeded"  // memoryRequiredMb > memoryBudgetMb
  | "platform_mismatch"       // MLX provider on non-Apple-Silicon
  | "unavailable"             // isAvailable() returned false
  | "phase2_placeholder";     // provider is a Phase 2 stub (future-webgpu)

export interface ProviderScore {
  readonly providerId: string;
  readonly totalScore: number;
  readonly breakdown: ScoreBreakdown;
}

export interface ScoreBreakdown {
  readonly base: number;             // 100 − (priority × 10), min 0
  readonly taskAffinity: number;     // +20 match, 0 neutral, −30 mismatch
  readonly latencyGoal: number;      // ±20 based on model size + goal
  readonly deviceAffinity: number;   // +15 MLX on Apple Silicon
  readonly preferenceBonus: number;  // +50 when provider matches preferredProviderId
}
```

### 3.5 Provider registration

```typescript
/**
 * A provider plus the routing metadata the router needs to score it.
 */
export interface ProviderRegistration {
  readonly provider: ModelProviderApi;

  /**
   * Approximate RAM this provider's active model consumes, in MB.
   * 0 = unknown — memory budget checks are skipped for this provider.
   */
  readonly memoryRequiredMb: number;

  /**
   * Task types this provider handles particularly well.
   * Empty array = handles all tasks equally (no task affinity adjustment).
   */
  readonly taskAffinity: readonly ModelTaskType[];

  /**
   * Whether this provider requires external internet access.
   * Set false for all local providers (PrismML, MLX, Ollama, mock).
   */
  readonly requiresNetwork: boolean;

  /**
   * Whether this provider is a Phase 2 placeholder.
   * Phase 2 placeholders are always excluded from normal routing.
   * Can only be selected via an exact preferredProviderId match,
   * in which case they throw NOT_IMPLEMENTED.
   */
  readonly isPlaceholder: boolean;

  /**
   * Free-form tags used in logs and event payloads.
   * Examples: ["local", "gguf", "apple-silicon"]
   */
  readonly tags: readonly string[];
}
```

---

## 4. Router API

```typescript
export interface RouterHealth {
  readonly status: "UNKNOWN" | "READY" | "DEGRADED" | "SHUTDOWN";
  readonly totalProviders: number;
  readonly availableProviders: number;
  readonly lastDecisionAt: number | null;
}

export interface ModelProviderRouterApi {
  // ── Provider management ───────────────────────────────────────────────

  /**
   * Register a provider with its routing metadata.
   * Re-registering an existing provider_id replaces the previous entry.
   * Does not boot the provider — call boot() on the provider separately.
   */
  addProvider(registration: ProviderRegistration): void;

  /**
   * Unregister a provider. Returns true if removed, false if not found.
   */
  removeProvider(providerId: string): boolean;

  /**
   * Return the provider instance for a given ID, or null.
   */
  getProvider(providerId: string): ModelProviderApi | null;

  /**
   * Return all registered provider registrations.
   */
  listRegistrations(): readonly ProviderRegistration[];

  // ── Routing ───────────────────────────────────────────────────────────

  /**
   * Select the best available provider for the given routing request.
   * Runs the full scoring pipeline and returns the winning ModelProviderApi.
   * Throws RouterError("NO_PROVIDER_AVAILABLE") if no provider passes all filters.
   * Emits model.router.decision.
   */
  select(request?: RoutingRequest): Promise<ModelProviderApi>;

  /**
   * Like select(), but also returns the full RoutingDecision record.
   * Use this when the caller needs to log or display the routing rationale.
   */
  selectWithDecision(
    request?: RoutingRequest,
  ): Promise<{ provider: ModelProviderApi; decision: RoutingDecision }>;

  /**
   * Convenience method: routes then calls provider.complete().
   * Equivalent to (await router.select(routing)).complete(request).
   * Emits model.router.decision (from select) plus ai.inference.* (from the provider).
   */
  complete(
    request: CompletionRequest,
    routing?: RoutingRequest,
  ): Promise<CompletionResponse>;

  // ── Availability ──────────────────────────────────────────────────────

  /**
   * Call isAvailable() on every registered provider concurrently.
   * Returns a Map<providerId, boolean> with the latest availability for each.
   * Never throws — individual failures are recorded as false.
   */
  checkAllAvailability(): Promise<Map<string, boolean>>;

  // ── Lifecycle ─────────────────────────────────────────────────────────

  /**
   * Boot all registered providers concurrently.
   * Individual provider boot failures are captured in health state; not thrown.
   */
  boot(): Promise<void>;

  /**
   * Shut down all registered providers concurrently.
   */
  shutdown(): Promise<void>;

  /** Synchronous health snapshot. Never probes providers. */
  getHealth(): RouterHealth;
}
```

---

## 5. Scoring Algorithm

`select()` runs the following pipeline sequentially. Every step that eliminates a provider appends to `RoutingDecision.rejectedProviders` with a typed `RejectionReason`.

### 5.1 Step 1 — Build candidate list

Start with all registered providers sorted by ascending `provider.priority`. Lower priority number = appears earlier = preferred over higher numbers.

### 5.2 Step 2 — Apply hard filters (order matters)

Each filter is applied in the order listed. A provider excluded by an earlier filter is not re-evaluated by later filters.

```
Filter                    Reason code              Condition
──────────────────────    ─────────────────────    ─────────────────────────────────
Phase 2 placeholder       phase2_placeholder        registration.isPlaceholder === true
Policy blocked            policy_blocked            id in policyConstraints.blockedProviders
Policy allow-list         policy_not_allowed        allowedProviders set AND id not in list
Offline requirement       offline_required          offlineOnly AND registration.requiresNetwork
Memory budget             memory_budget_exceeded    memoryRequiredMb > memoryBudgetMb
                                                    (skip if memoryRequiredMb === 0 or budget absent)
Platform (MLX)            platform_mismatch         provider.kind === "llm" AND tags include "mlx"
                                                    AND (deviceProfile absent OR !hasAppleSilicon)
Availability              unavailable               isAvailable() === false
                                                    (live probe if requireLiveAvailabilityCheck;
                                                     cached health otherwise)
```

If `preferredProviderId` is set and the preferred provider passes all filters, move it to the front of the candidate list (before scoring).

If no candidates remain after filtering, throw `RouterError("NO_PROVIDER_AVAILABLE")`.

### 5.3 Step 3 — Score remaining candidates

Score each candidate across five dimensions. Sum the dimensions to get `totalScore`.

```
Dimension          Formula
─────────────────  ────────────────────────────────────────────────────────────
base               max(0, 100 − (provider.priority × 10))
                     priority=1  → 90
                     priority=2  → 80
                     priority=10 → 0
                     priority=99 → 0 (clamped, never negative)

taskAffinity       taskType absent           → 0
                   taskAffinity is empty     → 0  (handles all tasks equally)
                   taskType in affinity list → +20
                   taskType NOT in list      → −30

latencyGoal        "low"     + memoryRequiredMb ≥ 4000 MB → −20
                   "quality" + memoryRequiredMb < 2000 MB → −10
                   all other combinations                 → 0

deviceAffinity     tags include "apple-silicon"
                   AND deviceProfile.hasAppleSilicon      → +15
                   otherwise                              → 0

preferenceBonus    providerId === preferredProviderId     → +50
                   otherwise                             → 0
```

### 5.4 Step 4 — Select winner

Sort scored candidates descending by `totalScore`. Break ties by ascending `provider.priority`. Select index 0.

Set `RoutingDecision.fallback = true` if:
- A `preferredProviderId` was set AND the preferred provider did not win (was either filtered or outscored after its preference bonus).

Set `RoutingDecision.preferenceHonoured = true` if:
- A `preferredProviderId` was set AND the winning provider's ID matches it.

### 5.5 Scoring example

Three providers registered. Request: `taskType: "coding"`, `latencyGoal: "quality"`, `memoryBudgetMb: 5000`.

```
Provider            priority  mem(MB)  taskAffinity   base  task  lat  dev  pref  total
──────────────────  ────────  ───────  ─────────────  ────  ────  ───  ───  ────  ─────
prismml-bonsai-8b      1       4800    [coding,...]     90  +20    0    0    0    110
prismml-bonsai-4b      1       2400    [coding,...]     90  +20  −10    0    0    100
optional-ollama       10       3200    []                0    0    0    0    0      0
```

Winner: `prismml-bonsai-8b` (score 110).

---

## 6. Built-in Provider Descriptors

The router package exports typed defaults for each named provider. These are descriptors only — the caller supplies the actual `ModelProviderApi` instance.

```typescript
export const PROVIDER_DEFAULTS = {
  PRISMML_BONSAI: {
    memoryRequiredMb: 4_800,      // 8B GGUF Q4_K_M; override for 4B or 1.7B
    taskAffinity: [] as ModelTaskType[],  // handles all tasks
    requiresNetwork: false,
    isPlaceholder: false,
    tags: ["local", "gguf", "llama.cpp"],
  },
  BONSAI_MLX: {
    memoryRequiredMb: 1_100,      // 8B MLX 1-bit; override for smaller models
    taskAffinity: [] as ModelTaskType[],
    requiresNetwork: false,
    isPlaceholder: false,
    tags: ["local", "mlx", "apple-silicon"],
  },
  OPTIONAL_OLLAMA: {
    memoryRequiredMb: 0,          // unknown; skip memory filter
    taskAffinity: [] as ModelTaskType[],
    requiresNetwork: false,
    isPlaceholder: false,
    tags: ["local", "ollama", "optional"],
  },
  FUTURE_WEBGPU: {
    memoryRequiredMb: 0,
    taskAffinity: [] as ModelTaskType[],
    requiresNetwork: false,
    isPlaceholder: true,          // always excluded from normal routing
    tags: ["placeholder", "webgpu", "phase2"],
  },
  MOCK_TEST_PROVIDER: {
    memoryRequiredMb: 0,
    taskAffinity: [] as ModelTaskType[],
    requiresNetwork: false,
    isPlaceholder: false,
    tags: ["mock", "test"],
  },
} as const;
```

### 6.1 Mock test provider

The mock is a concrete `ModelProviderApi` implementation exported from the router package. It is designed to be the sole provider in unit tests.

```typescript
export interface MockProviderOptions {
  /** Provider ID. Default: "mock-test-provider". */
  providerId?: string;
  /** Response content. Default: "Mock response." */
  responseContent?: string;
  /** Simulated response latency in ms. Default: 0. */
  latencyMs?: number;
  /** If true, complete() rejects with a generic error. Default: false. */
  failWithError?: boolean;
  /** If set, isAvailable() returns this value. Default: true. */
  available?: boolean;
}

export function createMockProvider(options?: MockProviderOptions): ModelProviderApi;
```

`createMockProvider()` returns a fully functional `ModelProviderApi` with:
- `priority`: `100`
- `isAvailable()`: returns `options.available ?? true` — never throws
- `complete()`: returns a synthetic `CompletionResponse` with fixed content, correct `usage` fields set to 1/1/2, and `durationMs` matching `options.latencyMs`
- `boot()` and `shutdown()`: resolve immediately
- `getHealth()`: returns `{ status: "HEALTHY" }`

---

## 7. Error Type

```typescript
export const RouterErrorCode = {
  NO_PROVIDER_AVAILABLE: "NO_PROVIDER_AVAILABLE",  // all candidates filtered/unavailable
  PROVIDER_NOT_FOUND:    "PROVIDER_NOT_FOUND",      // getProvider() on unknown id
  ROUTING_FAILED:        "ROUTING_FAILED",           // unexpected internal error
} as const;

export type RouterErrorCode =
  (typeof RouterErrorCode)[keyof typeof RouterErrorCode];

export class RouterError extends Error {
  readonly code: RouterErrorCode;
  readonly decision: RoutingDecision | null;

  constructor(code: RouterErrorCode, message: string, decision?: RoutingDecision) {
    super(message);
    this.name = "RouterError";
    this.code = code;
    this.decision = decision ?? null;
  }
}
```

When `NO_PROVIDER_AVAILABLE` is thrown, the partial `RoutingDecision` (with all rejections recorded) is attached to the error so the caller can log why every provider was excluded.

---

## 8. Events

All events are fire-and-forget (`bus.publish(...).catch(() => {})`). Source is `"model-router"`.

### 8.1 `model.router.decision`

Emitted once per `select()` / `selectWithDecision()` call, after a winner is chosen.

```typescript
payload: {
  decisionId: string;
  selectedProviderId: string;
  taskType: ModelTaskType | null;
  latencyGoal: LatencyGoal;
  memoryBudgetMb: number | null;
  fallback: boolean;
  preferenceHonoured: boolean;
  candidateCount: number;
  rejectedCount: number;
  rejectedProviders: Array<{ providerId: string; reason: RejectionReason }>;
  winnerScore: number;
  scores: Array<{ providerId: string; totalScore: number }>;
}
```

This event is **auditable**: it is written to the `AuditLogApi` with `actor: "model-router"`, `action: "model.router.select"`, `decision: "ALLOW"`.

### 8.2 `model.router.no_provider`

Emitted when `select()` throws `NO_PROVIDER_AVAILABLE`.

```typescript
payload: {
  taskType: ModelTaskType | null;
  registeredCount: number;
  rejectedProviders: Array<{ providerId: string; reason: RejectionReason }>;
  policyConstraints: RouterPolicyConstraints | null;
}
```

This event is **auditable** with `decision: "DENY"`.

---

## 9. Factory

```typescript
export interface ModelProviderRouterOptions {
  bus?: EventBusApi;
  auditLog?: AuditLogApi;   // optional; decision events are audited if provided
}

export function createModelProviderRouter(
  options?: ModelProviderRouterOptions,
): ModelProviderRouterApi;
```

---

## 10. Default Routing Behaviour (No Request)

When `select()` is called with no `RoutingRequest` (or an empty one), the router:

1. Skips all phase-2 placeholders
2. Applies no policy, memory, or platform filters
3. Uses cached availability (no live probe)
4. Scores by `base` + `preferenceBonus` only (all other dimensions = 0)
5. Selects the provider with the highest base score → lowest priority number

Under default conditions with only PrismML registered: **PrismML always wins** (base score 90). With PrismML + Ollama: PrismML wins (90 vs 0). With only mock registered: mock wins (base 0, but the only candidate).

---

## 11. Test Specification

### 11.1 File location

```
packages/ai-provider/src/__tests__/router.test.ts
```

### 11.2 Test setup

```typescript
import { vi, describe, it, expect, beforeEach } from "vitest";
import {
  createModelProviderRouter,
  createMockProvider,
  PROVIDER_DEFAULTS,
  RouterError,
} from "../router.ts";
import type { ProviderRegistration, RoutingRequest } from "../router.ts";

function mockRegistration(
  providerId: string,
  priority: number,
  overrides: Partial<ProviderRegistration> = {},
): ProviderRegistration {
  return {
    provider: createMockProvider({ providerId }),
    memoryRequiredMb: 2_400,
    taskAffinity: [],
    requiresNetwork: false,
    isPlaceholder: false,
    tags: [],
    ...overrides,
  };
}

function makeRouter() {
  return createModelProviderRouter();
}
```

### 11.3 Provider management tests

**`describe("addProvider / removeProvider")`**

| Test | Expected |
|------|----------|
| addProvider stores the registration | `getProvider(id)` non-null |
| addProvider re-registration replaces entry | single entry after two adds |
| removeProvider returns true for known id | `true` |
| removeProvider returns false for unknown id | `false` |
| getProvider returns null for unknown id | `null` |
| listRegistrations returns all registrations | length matches add count |
| listRegistrations returns snapshot | mutation does not affect registry |

### 11.4 Selection tests — no filters

**`describe("select — default routing")`**

| Test | Setup | Expected |
|------|-------|----------|
| selects sole registered provider | one provider | that provider |
| selects lowest-priority-number provider | two providers, priority 1 + 10 | priority-1 provider |
| selects mock when it is the only provider | only mock | mock provider |
| resolves even with a single unavailable provider that is the only one | `isAvailable = false` → NO_PROVIDER_AVAILABLE | throws `RouterError("NO_PROVIDER_AVAILABLE")` |
| prefers Bonsai (priority 1) over Ollama (priority 10) | both registered | Bonsai wins |

### 11.5 Selection tests — preferred provider

**`describe("select — preferredProviderId")`**

| Test | Setup | Expected |
|------|-------|----------|
| honours preferred provider when available | two providers, prefer the lower-priority one | preferred wins |
| fallbacks when preferred unavailable | preferred has isAvailable=false | other provider wins |
| decision.preferenceHonoured is true | preferred wins | `true` |
| decision.preferenceHonoured is false | preferred filtered out | `false` |
| decision.fallback is true when preferred skipped | preferred unavailable | `true` |
| decision.fallback is false when preferred wins | preferred wins | `false` |

### 11.6 Selection tests — policy constraints

**`describe("select — policy")`**

| Test | Constraint | Expected |
|------|-----------|----------|
| blockedProviders excludes provider | block provider A | provider B wins |
| blockedProviders blocks all → throws | block all | `RouterError("NO_PROVIDER_AVAILABLE")` |
| allowedProviders restricts to whitelist | allow only B, register A+B | B wins |
| allowedProviders empty whitelist → throws | `allowedProviders: []` | throws |
| offlineOnly excludes network providers | mark A as requiresNetwork | A excluded |
| offlineOnly + only network provider → throws | all requiresNetwork | throws |
| rejection reason is correct | block A | rejected with `"policy_blocked"` |

### 11.7 Selection tests — memory budget

**`describe("select — memory budget")`**

| Test | Setup | Expected |
|------|-------|----------|
| excludes provider over budget | A=4800MB, budget=3000 | A rejected |
| selects provider under budget | A=4800MB, B=2400MB, budget=3000 | B wins |
| skips memory check when memoryRequiredMb=0 | provider memory=0, budget=1000 | not excluded |
| rejection reason is memory_budget_exceeded | A over budget | correct reason |
| all over budget → throws | budget=100, all >100MB | throws |

### 11.8 Selection tests — latency goal

**`describe("select — latencyGoal")`**

| Test | Setup | Expected |
|------|-------|----------|
| "low" penalises large model (≥4000MB) | two providers, low goal | smaller wins |
| "quality" penalises small model (<2000MB) | two providers, quality goal | larger wins |
| "balanced" applies no penalty | two providers, balanced | priority decides |

### 11.9 Selection tests — task affinity

**`describe("select — taskAffinity")`**

| Test | Setup | Expected |
|------|-------|----------|
| coding task prefers coding-affinity provider | A=[coding], B=[] | A wins |
| non-matching affinity penalises provider | A=[summarization], task=coding | A gets -30 |
| no task type → no affinity bonus applied | no taskType | priority decides |
| empty affinity list is task-neutral | provider with [] | no bonus or penalty |

### 11.10 Selection tests — platform / MLX

**`describe("select — platform filters")`**

| Test | Setup | Expected |
|------|-------|----------|
| MLX provider excluded when no deviceProfile | tags=["mlx","apple-silicon"] | excluded |
| MLX provider excluded on non-Apple device | `hasAppleSilicon: false` | excluded |
| MLX provider selected on Apple Silicon | `hasAppleSilicon: true` | not excluded |
| MLX device affinity adds +15 to score | Apple Silicon, MLX + PrismML | MLX gets bonus |
| rejection reason is platform_mismatch | non-Apple with MLX | correct reason |

### 11.11 Placeholder tests

**`describe("select — placeholders")`**

| Test | Expected |
|------|----------|
| phase2 placeholder always excluded | `isPlaceholder: true` | excluded |
| placeholder with fallback to real provider | placeholder + real → real wins | correct |
| rejection reason is phase2_placeholder | placeholder filtered | correct reason |

### 11.12 Availability tests

**`describe("availability")`**

| Test | Expected |
|------|----------|
| unavailable provider excluded from selection | `isAvailable=false` → skipped | other wins |
| requireLiveAvailabilityCheck triggers live probe | flag set | `isAvailable()` called |
| cached health used when flag not set | no flag | `isAvailable()` not called during select |
| checkAllAvailability returns map for all providers | 3 providers | map size 3 |
| checkAllAvailability captures individual failures as false | one throws | false in map |

### 11.13 complete() convenience tests

**`describe("complete")`**

| Test | Expected |
|------|----------|
| calls select() then provider.complete() | mock registered | `complete()` called on provider |
| passes CompletionRequest to provider | request with messages | forwarded |
| returns CompletionResponse from provider | mock returns fixed response | content matches |
| throws NO_PROVIDER_AVAILABLE when no provider | no providers | throws |

### 11.14 Event tests

**`describe("events")`**

| Test | Expected |
|------|----------|
| emits model.router.decision on select | select + bus | event published |
| decision event has selectedProviderId | | correct field |
| decision event has rejectedProviders array | one filtered | non-empty array |
| emits model.router.no_provider on failure | no candidates | event published |
| no_provider event has rejectedProviders | | all providers listed |

### 11.15 mock provider tests

**`describe("createMockProvider")`**

| Test | Expected |
|------|----------|
| isAvailable() returns true by default | no options | `true` |
| isAvailable() returns false when configured | `available: false` | `false` |
| complete() returns mock content | `responseContent: "hi"` | `content === "hi"` |
| complete() rejects when failWithError is true | `failWithError: true` | rejects |
| getHealth() returns HEALTHY | | `status: "HEALTHY"` |
| boot() and shutdown() resolve | | no throw |

### 11.16 Required test count

Target: **≥ 65 tests**. All pass with `pnpm vitest run packages/ai-provider -- --testPathPattern=router`.

---

## 12. Implementation Checklist

```
packages/ai-provider/src/router.ts
  [ ] ModelTaskType union type
  [ ] DeviceProfile interface
  [ ] LatencyGoal type
  [ ] RouterPolicyConstraints interface
  [ ] RoutingRequest interface
  [ ] RejectionReason union type
  [ ] RejectedProvider interface
  [ ] ProviderScore interface
  [ ] ScoreBreakdown interface
  [ ] RoutingDecision interface
  [ ] ProviderRegistration interface
  [ ] RouterHealth interface
  [ ] ModelProviderRouterApi interface
  [ ] RouterErrorCode constant + type
  [ ] RouterError class (with decision attached)
  [ ] MockProviderOptions interface
  [ ] createMockProvider() factory
  [ ] PROVIDER_DEFAULTS constant
  [ ] ModelProviderRouterOptions interface
  [ ] createModelProviderRouter() factory
  [ ] addProvider() — stores registration
  [ ] removeProvider() — returns boolean
  [ ] getProvider() — null-safe
  [ ] listRegistrations() — snapshot
  [ ] select() — full pipeline: filter → score → emit
  [ ] selectWithDecision() — wraps select with decision return
  [ ] complete() — select + provider.complete()
  [ ] checkAllAvailability() — Promise.allSettled
  [ ] boot() — concurrent provider.boot()
  [ ] shutdown() — concurrent provider.shutdown()
  [ ] getHealth() — synchronous snapshot
  [ ] applyHardFilters() — internal helper, builds rejectedProviders
  [ ] scoreProvider() — returns ScoreBreakdown + totalScore
  [ ] buildDecision() — assembles RoutingDecision from pipeline state
  [ ] emitDecision() — publishes model.router.decision + audits if auditLog provided
  [ ] emitNoProvider() — publishes model.router.no_provider + audits as DENY

packages/ai-provider/src/__tests__/router.test.ts
  [ ] provider management: 7+ tests
  [ ] select default: 5+ tests
  [ ] select preferred: 6+ tests
  [ ] select policy: 7+ tests
  [ ] select memory: 5+ tests
  [ ] select latency: 3+ tests
  [ ] select task affinity: 4+ tests
  [ ] select platform/MLX: 5+ tests
  [ ] select placeholders: 3+ tests
  [ ] availability: 5+ tests
  [ ] complete(): 4+ tests
  [ ] events: 5+ tests
  [ ] createMockProvider: 6+ tests
```

---

## 13. Definition of Done

- [ ] `select()` returns the provider with priority 1 by default when PrismML is the only registered provider
- [ ] `select()` returns the mock provider when it is the only registered provider (test default)
- [ ] `select()` respects all seven routing dimensions: priority, task affinity, latency goal, memory budget, device profile, policy, availability
- [ ] `future-webgpu` registration (`isPlaceholder: true`) is always excluded from normal routing
- [ ] `optional-ollama` registration is only selected when PrismML and MLX are both unavailable (by priority ordering, not hard exclusion)
- [ ] `RouterError("NO_PROVIDER_AVAILABLE")` carries the partial `RoutingDecision` with all rejection reasons
- [ ] Every `select()` call emits exactly one `model.router.decision` event
- [ ] `model.router.decision` events are written to `AuditLogApi` when an `auditLog` is provided
- [ ] `createMockProvider()` is fully usable as a standalone `ModelProviderApi` in any test
- [ ] `pnpm vitest run packages/ai-provider` exits 0 with all tests passing (existing adapter tests + new router tests)
- [ ] No test calls `isAvailable()` on a real server
