# Spec: Pi Agent SDK Bridge

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `packages/agent-bridge`  
**Entry point:** `packages/agent-bridge/src/index.ts`

---

## 1. Responsibility

The Pi Agent SDK Bridge is the **default agent invocation path** in Menog OS Phase 1.2. It exposes a session-oriented interface that lets agent code send prompts and receive responses without knowing which inference backend is running. Internally, it translates Pi-style provider configs into `ModelProviderApi` instances and manages the session lifecycle on top of them.

The bridge:

1. Loads and validates typed Pi provider configs
2. Registers named providers (e.g., `"local-bonsai"`) backed by a `ModelProviderApi`
3. Opens and tracks named sessions: each session is bound to one provider + one model
4. Translates `PiPromptRequest` into `CompletionRequest` and back
5. Emits `agent.bridge.*` events for every significant lifecycle moment
6. Maps session errors to typed `PiBridgeError` — never leaks raw provider errors to callers
7. Provides a typed placeholder for Pi tools/skills (Phase 2 only in 1.2)
8. Accepts a `providerFactory` callback so tests substitute mock providers without network calls

The bridge does **not**:

- Start, stop, or manage the inference server process
- Handle streaming SSE responses (Phase 2)
- Persist sessions across process restarts
- Implement the Pi tool execution runtime (Phase 2)
- Perform auth against remote Pi endpoints (Phase 2)

---

## 2. Provider Config

### 2.1 Config structure

The bridge accepts pre-parsed Pi provider configs as typed JavaScript objects. YAML parsing is the caller's responsibility; the bridge receives the result.

```typescript
// packages/agent-bridge/src/index.ts

/**
 * Which HTTP API the provider server speaks.
 * Phase 1.2 only supports "openai-completions".
 * Other values are accepted without error but will throw at session creation.
 */
export type PiApiType =
  | "openai-completions"   // OpenAI-compatible /v1/chat/completions — Phase 1.2
  | "openai-chat"          // alias for openai-completions
  | "pi-native"            // Pi SDK native protocol — Phase 2
  | "anthropic";           // Anthropic Messages API — Phase 2

export interface PiModelEntry {
  /** Model identifier, e.g. "bonsai-8b". Sent as the `model` field in requests. */
  id: string;
  /** Human-readable display name, e.g. "Bonsai 1-Bit". */
  name: string;
  /** Optional context limit override. Falls back to provider default if absent. */
  context_limit?: number;
}

export interface PiProviderConfig {
  /** Base URL of the inference server's API. Must include the /v1 path segment. */
  baseUrl: string;
  /** Wire protocol the server speaks. */
  api: PiApiType;
  /**
   * API key. Use the string "none" for local servers that require no authentication.
   * An empty string is also treated as "none".
   */
  apiKey: string;
  /** Models this provider serves. At least one entry required. */
  models: PiModelEntry[];
}

/**
 * A map of named providers as they appear in the Pi config file.
 * Keys are provider names used in createSession() calls.
 *
 * Example:
 *   {
 *     "local-bonsai": {
 *       baseUrl: "http://localhost:8080/v1",
 *       api: "openai-completions",
 *       apiKey: "none",
 *       models: [{ id: "bonsai-8b", name: "Bonsai 1-Bit" }],
 *     }
 *   }
 */
export type PiProviderMap = Record<string, PiProviderConfig>;
```

### 2.2 Config validation rules

Validation runs inside `registerProvider()`. Throws `PiBridgeError("INVALID_CONFIG", ...)` on failure.

| Field | Rule |
|-------|------|
| provider name (key) | Non-empty string; no whitespace |
| `baseUrl` | Non-empty; starts with `http://` or `https://` |
| `api` | One of the four `PiApiType` values |
| `apiKey` | Non-empty string (the string `"none"` is valid) |
| `models` | Array with at least one entry |
| `models[].id` | Non-empty string |
| `models[].name` | Non-empty string |
| `models[].context_limit` | If present: integer ≥ 512 |

---

## 3. Session Types

### 3.1 Session status

```typescript
/**
 * IDLE        → session created, no prompt in flight
 * ACTIVE      → prompt currently being processed
 * TERMINATED  → session explicitly closed via terminateSession()
 * ERROR       → session entered an unrecoverable error state
 */
export type PiSessionStatus = "IDLE" | "ACTIVE" | "TERMINATED" | "ERROR";
```

### 3.2 Session record

```typescript
export interface PiBridgeSession {
  readonly sessionId: string;       // UUID-style, prefixed "sess_"
  readonly providerId: string;      // name from PiProviderMap
  readonly modelId: string;         // model id within the provider
  readonly modelName: string;       // display name
  readonly createdAt: number;       // Unix ms
  status: PiSessionStatus;
  lastActiveAt: number | null;      // Unix ms; null until first send()
  promptCount: number;              // total prompts sent in session
  errorReason: string | null;       // set when status === ERROR
}
```

---

## 4. Prompt / Response Types

### 4.1 Request

```typescript
export interface PiPromptRequest {
  /** The user-facing prompt text. */
  prompt: string;
  /** Optional system prompt prepended before the user message. */
  systemPrompt?: string;
  /** Maximum tokens to generate. Omitted if not set (server default applies). */
  maxTokens?: number;
  /** Sampling temperature (0–2). Defaults to 0.7. */
  temperature?: number;
  /**
   * Tools available in this turn.
   * Phase 1.2: must be empty or absent. Non-empty arrays throw NOT_IMPLEMENTED.
   */
  tools?: PiTool[];
  /** Forwarded as correlationId in the underlying CompletionRequest and events. */
  correlationId?: string;
}
```

### 4.2 Response

```typescript
export interface PiPromptResponse {
  readonly sessionId: string;
  readonly content: string;
  readonly usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
  };
  readonly finishReason: "stop" | "length" | "error" | "tool_call";
  readonly durationMs: number;
  /**
   * Tool calls requested by the model.
   * Phase 1.2: always an empty array.
   */
  readonly toolCalls: readonly PiToolCall[];
}
```

---

## 5. Tool Types (Phase 2 Placeholder)

These types are defined and exported in Phase 1.2 but their runtime behaviour is limited:
- `tools` in a request: throws `PiBridgeError("NOT_IMPLEMENTED")` if non-empty
- `toolCalls` in a response: always `[]`

```typescript
export interface PiTool {
  /** Unique name the model uses to invoke this tool. */
  name: string;
  description: string;
  /** JSON Schema describing the tool's parameters object. */
  parameters: Record<string, unknown>;
}

export interface PiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
```

---

## 6. Error Type

```typescript
export const PiBridgeErrorCode = {
  INVALID_CONFIG:       "INVALID_CONFIG",       // provider config validation failed
  PROVIDER_NOT_FOUND:   "PROVIDER_NOT_FOUND",   // registerProvider not called first
  MODEL_NOT_FOUND:      "MODEL_NOT_FOUND",       // model id not in provider's models list
  SESSION_NOT_FOUND:    "SESSION_NOT_FOUND",     // sessionId unknown or already terminated
  SESSION_TERMINATED:   "SESSION_TERMINATED",    // send() called on a terminated session
  SEND_FAILED:          "SEND_FAILED",           // underlying provider.complete() threw
  NOT_IMPLEMENTED:      "NOT_IMPLEMENTED",       // tools / pi-native / streaming
  UNSUPPORTED_API:      "UNSUPPORTED_API",       // api type not supported in Phase 1.2
} as const;

export type PiBridgeErrorCode =
  (typeof PiBridgeErrorCode)[keyof typeof PiBridgeErrorCode];

export class PiBridgeError extends Error {
  readonly code: PiBridgeErrorCode;
  readonly sessionId: string | undefined;

  constructor(code: PiBridgeErrorCode, message: string, sessionId?: string) {
    super(message);
    this.name = "PiBridgeError";
    this.code = code;
    this.sessionId = sessionId;
  }
}
```

---

## 7. Bridge API

```typescript
export interface PiBridgeHealth {
  readonly status: "UNKNOWN" | "READY" | "DEGRADED" | "SHUTDOWN";
  readonly providerCount: number;
  readonly activeSessionCount: number;
  readonly totalSessionCount: number;
}

export interface PiAgentBridgeApi {
  // ── Provider management ───────────────────────────────────────────────

  /**
   * Register a named provider from a Pi config entry.
   * Validates config and calls providerFactory to obtain a ModelProviderApi.
   * Boots the provider (non-blocking — boot failure is reflected in health).
   * Throws INVALID_CONFIG on bad config.
   * Throws UNSUPPORTED_API if config.api is not supported in Phase 1.2.
   * Re-registration of an existing name silently replaces the old provider.
   */
  registerProvider(name: string, config: PiProviderConfig): Promise<void>;

  /**
   * Convenience: register all providers from a PiProviderMap in parallel.
   * Resolves when all providers have been registered.
   * Individual failures surface in each provider's health status, not as throws.
   */
  registerProviders(map: PiProviderMap): Promise<void>;

  /** Return the config for a named provider, or null if not registered. */
  getProviderConfig(name: string): PiProviderConfig | null;

  /** List all registered provider names. */
  listProviders(): string[];

  // ── Session management ────────────────────────────────────────────────

  /**
   * Open a new session bound to one provider and one model.
   * Throws PROVIDER_NOT_FOUND if the provider has not been registered.
   * Throws MODEL_NOT_FOUND if the modelId is not in the provider's models list.
   * Returns the session record. Status starts as IDLE.
   * Emits agent.bridge.session.started.
   */
  createSession(providerId: string, modelId: string): Promise<PiBridgeSession>;

  /** Return a session record by sessionId, or null if unknown / terminated. */
  getSession(sessionId: string): PiBridgeSession | null;

  /** Return all sessions (including TERMINATED and ERROR). */
  listSessions(): readonly PiBridgeSession[];

  /**
   * Mark a session as TERMINATED.
   * Resolves immediately if already TERMINATED.
   * Throws SESSION_NOT_FOUND if sessionId is unknown.
   * Emits agent.bridge.session.terminated.
   */
  terminateSession(sessionId: string): Promise<void>;

  // ── Prompt / response ─────────────────────────────────────────────────

  /**
   * Send a prompt to the session's provider and return the response.
   *
   * 1. Validate that the session exists and is not TERMINATED or ERROR.
   * 2. Throw NOT_IMPLEMENTED if request.tools is non-empty.
   * 3. Set session status to ACTIVE; emit agent.bridge.prompt.sent.
   * 4. Build CompletionRequest from the prompt and provider config.
   * 5. Call provider.complete().
   * 6. On success: set status → IDLE; emit agent.bridge.response.received.
   * 7. On failure: set status → ERROR; emit agent.bridge.error; throw SEND_FAILED.
   * 8. Return PiPromptResponse.
   *
   * Throws SESSION_NOT_FOUND if sessionId unknown.
   * Throws SESSION_TERMINATED if session is already TERMINATED.
   * Throws NOT_IMPLEMENTED if tools are provided.
   * Throws SEND_FAILED if the underlying complete() throws.
   */
  send(sessionId: string, request: PiPromptRequest): Promise<PiPromptResponse>;

  // ── Lifecycle ─────────────────────────────────────────────────────────

  /** Boot the bridge. Resolves immediately; providers boot independently. */
  boot(): Promise<void>;

  /**
   * Shut down all providers and clear all sessions.
   * Emits agent.bridge.session.terminated for every active session before shutdown.
   */
  shutdown(): Promise<void>;

  /** Synchronous health snapshot. Never probes providers — reads cached state. */
  getHealth(): PiBridgeHealth;
}
```

---

## 8. Factory

### 8.1 Provider factory callback

The bridge does not import the PrismML adapter directly. Instead, it receives a `providerFactory` callback that converts a `PiProviderConfig` + model ID into a `ModelProviderApi`. This keeps the dependency one-directional and makes the bridge testable without a real inference server.

```typescript
import type { ModelProviderApi } from "@menog-os/ai-provider";

/**
 * Called by the bridge when registerProvider() is invoked.
 * Must return a ready-to-boot ModelProviderApi for the given provider config.
 * The bridge will call provider.boot() after factory returns.
 */
export type PiProviderFactory = (
  name: string,
  config: PiProviderConfig,
) => ModelProviderApi;
```

**Default factory** (production wiring in `apps/runtime-daemon/src/main.ts`):

```typescript
import { createPrismMlAdapter } from "@menog-os/ai-provider/adapters/prismml";

const defaultFactory: PiProviderFactory = (name, config) =>
  createPrismMlAdapter({
    config: {
      provider_id: name,
      base_url: config.baseUrl,
      model_id: config.models[0]!.id,
      model_format: "gguf",
      runtime_type: "prismml",
      timeout_ms: 60_000,
      max_context_tokens: config.models[0]?.context_limit ?? 4_096,
    },
  });
```

The `api` type is checked before calling the factory:

```typescript
// Only openai-completions and openai-chat are supported in Phase 1.2
if (config.api !== "openai-completions" && config.api !== "openai-chat") {
  throw new PiBridgeError("UNSUPPORTED_API", `api type "${config.api}" is not supported in Phase 1.2`);
}
```

### 8.2 Factory options and signature

```typescript
export interface PiAgentBridgeOptions {
  /**
   * Factory that converts a Pi provider config into a ModelProviderApi.
   * Required — the bridge has no built-in default to avoid importing adapters.
   */
  providerFactory: PiProviderFactory;
  /** EventBus for emitting agent.bridge.* events. Suppressed if absent. */
  bus?: EventBusApi;
}

export function createPiAgentBridge(options: PiAgentBridgeOptions): PiAgentBridgeApi;
```

---

## 9. Prompt Translation

When `send()` is called, the bridge constructs a `CompletionRequest` from the `PiPromptRequest` and the session's model entry:

```typescript
const messages: CompletionMessage[] = [];

if (request.systemPrompt) {
  messages.push({ role: "system", content: request.systemPrompt });
}
messages.push({ role: "user", content: request.prompt });

const completionRequest: CompletionRequest = {
  model: session.modelId,
  messages,
  temperature: request.temperature ?? 0.7,
  maxTokens: request.maxTokens,           // omitted if undefined
  correlationId: request.correlationId,
};
```

The response is mapped back:

```typescript
const response: PiPromptResponse = {
  sessionId,
  content: completionResponse.content,
  usage: {
    promptTokens: completionResponse.usage.promptTokens,
    completionTokens: completionResponse.usage.completionTokens,
    totalTokens: completionResponse.usage.totalTokens,
  },
  finishReason: completionResponse.finishReason,  // "stop" | "length" | "error" unchanged
  durationMs: completionResponse.durationMs,
  toolCalls: [],  // Phase 1.2: always empty
};
```

---

## 10. Events

All events use `bus.publish(createRuntimeEvent({ ... })).catch(() => {})` — fire-and-forget. Source is always `"pi-agent-bridge"`.

### 10.1 Event taxonomy

```
agent.bridge.session.started        → session created
agent.bridge.session.terminated     → session closed (explicit or shutdown)
agent.bridge.prompt.sent            → prompt dispatched to provider
agent.bridge.response.received      → response returned from provider
agent.bridge.error                  → send() failed
```

### 10.2 Payloads

**`agent.bridge.session.started`**
```typescript
{
  sessionId: string;
  providerId: string;
  modelId: string;
  modelName: string;
}
```

**`agent.bridge.session.terminated`**
```typescript
{
  sessionId: string;
  providerId: string;
  promptCount: number;
  reason: "explicit" | "shutdown";
}
```

**`agent.bridge.prompt.sent`**
```typescript
{
  sessionId: string;
  providerId: string;
  modelId: string;
  promptLength: number;      // request.prompt.length
  hasSystemPrompt: boolean;
  correlationId: string | null;
}
```

**`agent.bridge.response.received`**
```typescript
{
  sessionId: string;
  providerId: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  finishReason: string;
  correlationId: string | null;
}
```

**`agent.bridge.error`**
```typescript
{
  sessionId: string;
  providerId: string;
  modelId: string;
  errorCode: PiBridgeErrorCode;
  error: string;             // err.message
  correlationId: string | null;
}
```

---

## 11. Error Handling

| Scenario | Error code | Session status after |
|----------|-----------|----------------------|
| `registerProvider()` with bad config | `INVALID_CONFIG` | — (no session) |
| `registerProvider()` with unsupported api type | `UNSUPPORTED_API` | — (no session) |
| `createSession()` with unknown provider | `PROVIDER_NOT_FOUND` | — (not created) |
| `createSession()` with unknown model | `MODEL_NOT_FOUND` | — (not created) |
| `send()` with unknown sessionId | `SESSION_NOT_FOUND` | — |
| `send()` on TERMINATED session | `SESSION_TERMINATED` | `TERMINATED` (unchanged) |
| `send()` with `tools` non-empty | `NOT_IMPLEMENTED` | `IDLE` (unchanged) |
| `send()` → `complete()` throws | `SEND_FAILED` | `ERROR` |
| `terminateSession()` unknown id | `SESSION_NOT_FOUND` | — |

**SEND_FAILED wrapping rule:** The original `AiProviderError` or other error is wrapped in a `PiBridgeError("SEND_FAILED", ...)`. The original error's message is included in the `PiBridgeError` message. The original error is available as `cause` via `new PiBridgeError(..., { cause: original })` (standard ES2022 error chaining).

---

## 12. Test Specification

### 12.1 File location

```
packages/agent-bridge/src/__tests__/pi-bridge.test.ts
```

### 12.2 Test setup

```typescript
import { vi, describe, it, expect, beforeEach } from "vitest";
import { createPiAgentBridge } from "../index.ts";
import type { PiProviderConfig, PiProviderFactory } from "../index.ts";
import { PiBridgeError } from "../index.ts";
import type { ModelProviderApi } from "@menog-os/ai-provider";

function makeMockProvider(
  overrides: Partial<ModelProviderApi> = {},
): ModelProviderApi {
  return {
    name: "mock-provider",
    displayName: "Mock Provider",
    kind: "llm",
    priority: 1,
    boot: vi.fn().mockResolvedValue(undefined),
    shutdown: vi.fn().mockResolvedValue(undefined),
    isAvailable: vi.fn().mockResolvedValue(true),
    getHealth: vi.fn().mockReturnValue({ status: "HEALTHY" }),
    complete: vi.fn().mockResolvedValue({
      id: "resp-001",
      model: "bonsai-8b",
      provider: "local-bonsai",
      content: "Hello from Bonsai.",
      usage: { promptTokens: 10, completionTokens: 8, totalTokens: 18 },
      finishReason: "stop",
      durationMs: 42,
    }),
    ...overrides,
  };
}

const VALID_CONFIG: PiProviderConfig = {
  baseUrl: "http://localhost:8080/v1",
  api: "openai-completions",
  apiKey: "none",
  models: [
    { id: "bonsai-8b", name: "Bonsai 1-Bit" },
    { id: "bonsai-4b", name: "Bonsai 4B" },
  ],
};

function makeBridge(providerOverrides: Partial<ModelProviderApi> = {}) {
  const mockProvider = makeMockProvider(providerOverrides);
  const factory: PiProviderFactory = vi.fn().mockReturnValue(mockProvider);
  const bridge = createPiAgentBridge({ providerFactory: factory });
  return { bridge, factory, mockProvider };
}
```

### 12.3 Provider config tests

**`describe("registerProvider")`**

| Test | Input | Expected |
|------|-------|----------|
| registers valid provider | VALID_CONFIG | `listProviders()` includes name |
| calls providerFactory with name + config | register | factory called once |
| calls provider.boot() after factory | register | `boot` called |
| re-registration replaces old provider | register twice | `listProviders()` length unchanged |
| throws INVALID_CONFIG for empty name | `name: ""` | `PiBridgeError("INVALID_CONFIG")` |
| throws INVALID_CONFIG for bad baseUrl | `baseUrl: "ftp://..."` | throws |
| throws INVALID_CONFIG for empty models | `models: []` | throws |
| throws UNSUPPORTED_API for pi-native | `api: "pi-native"` | `PiBridgeError("UNSUPPORTED_API")` |
| throws UNSUPPORTED_API for anthropic | `api: "anthropic"` | throws |
| getProviderConfig returns config | registered | returns original config |
| getProviderConfig returns null for unknown | not registered | `null` |

**`describe("registerProviders")`**

| Test | Expected |
|------|----------|
| registers all providers from map | `listProviders().length` equals map keys |
| resolves when all providers booted | `await registerProviders(map)` resolves |

### 12.4 Session tests

**`describe("createSession")`**

| Test | Scenario | Expected |
|------|----------|----------|
| creates session with correct fields | valid provider + model | `sessionId`, `providerId`, `modelId`, `status: "IDLE"` |
| session id starts with "sess_" | any session | `sessionId.startsWith("sess_")` |
| throws PROVIDER_NOT_FOUND | unregistered provider | `PiBridgeError("PROVIDER_NOT_FOUND")` |
| throws MODEL_NOT_FOUND | model not in provider's list | `PiBridgeError("MODEL_NOT_FOUND")` |
| emits agent.bridge.session.started | valid session + bus | event published |
| getSession returns session after create | valid session | non-null |
| listSessions includes created session | two sessions created | length 2 |
| session.promptCount is 0 initially | any session | `0` |

**`describe("terminateSession")`**

| Test | Scenario | Expected |
|------|----------|----------|
| sets status to TERMINATED | active session | `session.status === "TERMINATED"` |
| is idempotent | terminate twice | does not throw |
| throws SESSION_NOT_FOUND | unknown id | `PiBridgeError("SESSION_NOT_FOUND")` |
| emits agent.bridge.session.terminated | terminate + bus | event published |
| terminated session still in listSessions | after terminate | present with TERMINATED status |

### 12.5 Prompt / response tests

**`describe("send — happy path")`**

| Test | Input | Expected |
|------|-------|----------|
| returns PiPromptResponse with content | valid request | `content === "Hello from Bonsai."` |
| maps usage fields correctly | mock usage | `promptTokens`, `completionTokens`, `totalTokens` |
| maps durationMs | mock response | `durationMs > 0` |
| maps finishReason | `finishReason: "stop"` | `"stop"` |
| increments session.promptCount | send once | `promptCount === 1` |
| updates session.lastActiveAt | send once | `lastActiveAt` is number |
| restores status to IDLE after success | send completes | `status === "IDLE"` |
| passes prompt as user message | inspect complete() call | `messages[0].role === "user"`, `content === prompt` |
| passes systemPrompt as system message | request with systemPrompt | `messages[0].role === "system"` |
| omits system message when absent | no systemPrompt | messages has one entry |
| passes temperature to complete() | `temperature: 0.5` | `completionRequest.temperature === 0.5` |
| defaults temperature to 0.7 | no temperature | `completionRequest.temperature === 0.7` |
| passes maxTokens when set | `maxTokens: 512` | `completionRequest.maxTokens === 512` |
| passes correlationId | `correlationId: "abc"` | forwarded to complete() |
| toolCalls is always empty array | any response | `toolCalls.length === 0` |

**`describe("send — events")`**

| Test | Expected |
|------|----------|
| emits agent.bridge.prompt.sent | event published |
| emits agent.bridge.response.received on success | event published with usage fields |
| emits agent.bridge.error on failure | event published with errorCode |
| prompt.sent event has promptLength | `event.payload.promptLength === prompt.length` |

**`describe("send — error handling")`**

| Test | Scenario | Expected |
|------|----------|----------|
| throws SESSION_NOT_FOUND for unknown id | bad sessionId | `PiBridgeError("SESSION_NOT_FOUND")` |
| throws SESSION_TERMINATED for closed session | terminate then send | `PiBridgeError("SESSION_TERMINATED")` |
| throws NOT_IMPLEMENTED when tools provided | `tools: [{ name: "x", ... }]` | `PiBridgeError("NOT_IMPLEMENTED")` |
| throws SEND_FAILED when complete() throws | `complete` rejects | `PiBridgeError("SEND_FAILED")` |
| original error message in SEND_FAILED | `complete` rejects with "timeout" | message contains "timeout" |
| session status becomes ERROR on SEND_FAILED | complete() throws | `session.status === "ERROR"` |
| does not set ERROR on SESSION_TERMINATED | terminated session | status unchanged |

### 12.6 Lifecycle tests

**`describe("shutdown")`**

| Test | Expected |
|------|----------|
| calls provider.shutdown() for all providers | shutdown() | provider.shutdown called |
| marks active sessions as TERMINATED | session IDLE → terminate → shutdown | terminated emitted |
| getHealth returns SHUTDOWN after shutdown | post-shutdown | `status === "SHUTDOWN"` |

**`describe("getHealth")`**

| Test | Expected |
|------|----------|
| returns UNKNOWN before boot | no boot | `status === "UNKNOWN"` |
| returns READY after boot | after boot() | `status === "READY"` |
| providerCount equals registered providers | 2 registered | `providerCount === 2` |
| activeSessionCount reflects IDLE sessions | 1 session | `activeSessionCount === 1` |
| is synchronous | call getHealth() | not a Promise |

### 12.7 Required test count

Target: **≥ 55 tests**. All pass with `pnpm vitest run packages/agent-bridge`.

---

## 13. Implementation Checklist

```
packages/agent-bridge/package.json
  [ ] name: "@menog-os/agent-bridge"
  [ ] dependencies: @menog-os/shared-types, @menog-os/event-bus, @menog-os/ai-provider
  [ ] type: "module"

packages/agent-bridge/tsconfig.json
  [ ] extends ../../tsconfig.base.json
  [ ] references: shared-types, event-bus, ai-provider

packages/agent-bridge/src/index.ts
  [ ] PiApiType union type
  [ ] PiModelEntry interface
  [ ] PiProviderConfig interface
  [ ] PiProviderMap type
  [ ] PiSessionStatus union type
  [ ] PiBridgeSession interface
  [ ] PiPromptRequest interface
  [ ] PiPromptResponse interface
  [ ] PiTool interface
  [ ] PiToolCall interface
  [ ] PiBridgeErrorCode constant + type
  [ ] PiBridgeError class (with ES2022 cause support)
  [ ] PiBridgeHealth interface
  [ ] PiAgentBridgeApi interface
  [ ] PiProviderFactory type
  [ ] PiAgentBridgeOptions interface
  [ ] createPiAgentBridge() factory
  [ ] validateProviderConfig() helper (throws INVALID_CONFIG)
  [ ] resolveModelEntry() helper (throws MODEL_NOT_FOUND)
  [ ] buildCompletionRequest() helper (PiPromptRequest → CompletionRequest)
  [ ] mapCompletionResponse() helper (CompletionResponse → PiPromptResponse)
  [ ] registerProvider() — validate, factory, boot, store
  [ ] registerProviders() — parallel registerProvider() calls
  [ ] getProviderConfig() — synchronous, never throws
  [ ] listProviders() — string[] snapshot
  [ ] createSession() — validate, create, emit, store
  [ ] getSession() — null-safe lookup
  [ ] listSessions() — snapshot of all sessions
  [ ] terminateSession() — idempotent, emit, mark TERMINATED
  [ ] send() — validate, translate, complete(), map, emit
  [ ] boot() — set READY health
  [ ] shutdown() — terminate sessions, shutdown providers, set SHUTDOWN
  [ ] getHealth() — synchronous snapshot

packages/agent-bridge/src/__tests__/pi-bridge.test.ts
  [ ] registerProvider: 11+ tests
  [ ] registerProviders: 2+ tests
  [ ] createSession: 8+ tests
  [ ] terminateSession: 5+ tests
  [ ] send happy path: 15+ tests
  [ ] send events: 4+ tests
  [ ] send error handling: 9+ tests
  [ ] shutdown + getHealth: 5+ tests
```

---

## 14. Definition of Done

- [ ] `createPiAgentBridge({ providerFactory })` returns a functional bridge with no side effects
- [ ] `registerProvider()` validates config and throws `INVALID_CONFIG` or `UNSUPPORTED_API` synchronously before calling the factory
- [ ] `registerProvider()` calls `providerFactory` once and then `provider.boot()` once
- [ ] `createSession()` throws `PROVIDER_NOT_FOUND` / `MODEL_NOT_FOUND` with typed errors
- [ ] `send()` correctly translates `PiPromptRequest` → `CompletionRequest` → `PiPromptResponse`
- [ ] `send()` with `tools: [...]` (non-empty) throws `NOT_IMPLEMENTED` before calling the provider
- [ ] `send()` failure wraps the original error as `PiBridgeError("SEND_FAILED")` and sets session status to ERROR
- [ ] All five `agent.bridge.*` events are emitted with correct payloads
- [ ] `shutdown()` terminates all active sessions and calls `provider.shutdown()` on every registered provider
- [ ] Test suite has zero real network calls — all providers are mock `ModelProviderApi` instances
- [ ] `pnpm vitest run packages/agent-bridge` exits 0 with ≥ 55 tests passing
- [ ] Root `tsconfig.json` references `packages/agent-bridge`
- [ ] `vitest.config.ts` resolves `@menog-os/agent-bridge` alias
