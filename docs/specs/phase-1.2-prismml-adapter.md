# Spec: PrismML llama.cpp Runtime Adapter

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Implements:** `ModelProviderApi` (from `packages/ai-provider`)  
**Lives in:** `packages/ai-provider/src/adapters/prismml.ts`

---

## 1. Responsibility

The PrismML adapter is the **default LLM provider** in Menog OS Phase 1.2. It wraps a locally running llama.cpp-compatible inference server (PrismML, vanilla llama.cpp, or any server that speaks the same HTTP API) and exposes it through the provider-agnostic `ModelProviderApi` interface.

The adapter:

1. Validates and stores its configuration at construction time
2. Probes the server's health endpoint during `boot()` and on `isAvailable()` calls
3. Queries `GET /v1/models` to discover the model metadata the server is serving
4. Sends `POST /v1/chat/completions` (OpenAI-compatible wire format) for every completion
5. Measures wall-clock latency and captures token usage from the response
6. Emits structured `ai.inference.*` events to the EventBus on every operation
7. Returns `isAvailable() = false` cleanly when the server is unreachable — never throws from health checks

The adapter does **not**:

- Manage, download, or quantize model files
- Start or stop the inference server process
- Implement streaming SSE responses (placeholder only in Phase 1.2)
- Cache completions
- Perform request batching

---

## 2. Configuration

### 2.1 Config type

```typescript
// packages/ai-provider/src/adapters/prismml.ts

export type ModelFormat =
  | "gguf"          // most common llama.cpp format
  | "ggml"          // legacy format
  | "safetensors"   // HuggingFace format (via compatible server)
  | "unknown";

export type RuntimeType =
  | "llama.cpp"     // vanilla llama.cpp server
  | "prismml"       // PrismML-managed llama.cpp
  | "unknown";

export interface PrismMlAdapterConfig {
  /** Unique identifier in the provider router. Becomes ModelProviderApi.name. */
  provider_id: string;

  /**
   * Base URL of the inference server's OpenAI-compatible API.
   * Must include the /v1 path segment.
   * Default: "http://localhost:8080/v1"
   */
  base_url: string;

  /**
   * Model identifier to send in completion requests.
   * Must match a model ID returned by GET /v1/models (or the server's configured default).
   * Example: "llama3-8b-q4_k_m"
   */
  model_id: string;

  /**
   * Format of the model file on disk.
   * Used in event payloads only — does not affect HTTP requests.
   */
  model_format: ModelFormat;

  /**
   * Runtime serving the model.
   * Used in event payloads only — does not affect HTTP requests.
   */
  runtime_type: RuntimeType;

  /**
   * Per-request HTTP timeout in milliseconds.
   * Completion requests use this value. Health checks use min(timeout_ms, 5000).
   * Default: 60_000
   */
  timeout_ms: number;

  /**
   * Model's maximum context window in tokens.
   * Used to validate requests before sending and captured in event payloads.
   * Default: 4096
   */
  max_context_tokens: number;
}
```

### 2.2 Defaults

```typescript
export const PRISMML_ADAPTER_DEFAULTS = {
  base_url:           "http://localhost:8080/v1",
  timeout_ms:         60_000,
  max_context_tokens: 4_096,
  model_format:       "gguf" as ModelFormat,
  runtime_type:       "prismml" as RuntimeType,
} as const;
```

### 2.3 Config validation rules

All validation runs at construction time inside `createPrismMlAdapter()`. Throws `AiProviderError("INVALID_REQUEST", <message>)` synchronously on invalid config — no `boot()` call needed to surface config errors.

| Field | Rule |
|-------|------|
| `provider_id` | Non-empty string, no whitespace |
| `base_url` | Non-empty string; must start with `http://` or `https://`; must end with `/v1` |
| `model_id` | Non-empty string |
| `model_format` | One of `"gguf"`, `"ggml"`, `"safetensors"`, `"unknown"` |
| `runtime_type` | One of `"llama.cpp"`, `"prismml"`, `"unknown"` |
| `timeout_ms` | Integer ≥ 1000 and ≤ 600_000 |
| `max_context_tokens` | Integer ≥ 512 and ≤ 2_097_152 |

### 2.4 Factory signature

```typescript
export interface PrismMlAdapterOptions {
  config: PrismMlAdapterConfig;
  bus?: EventBusApi;           // optional — events silently suppressed if absent
  priority?: number;           // ModelProviderApi.priority, default 1
  fetchImpl?: typeof fetch;    // injectable for tests; defaults to globalThis.fetch
}

export function createPrismMlAdapter(options: PrismMlAdapterOptions): PrismMlAdapterApi;
```

---

## 3. Extended Interface

The adapter implements `ModelProviderApi` and adds PrismML-specific accessors. The router interacts with it only through `ModelProviderApi`. Code that has direct access (e.g., daemon wiring in `main.ts`) may use `PrismMlAdapterApi` for introspection.

```typescript
export interface PrismMlServerModel {
  readonly id: string;
  readonly object: "model";
  readonly created: number;
  readonly ownedBy: string;
}

export interface PrismMlModelMetadata {
  readonly modelId: string;
  readonly format: ModelFormat;
  readonly runtimeType: RuntimeType;
  readonly maxContextTokens: number;
  readonly serverModels: readonly PrismMlServerModel[];
  readonly discoveredAt: number;
}

export interface PrismMlAdapterApi extends ModelProviderApi {
  /** Returns model metadata discovered during boot(), or null if not yet booted. */
  getModelMetadata(): PrismMlModelMetadata | null;

  /**
   * Calls GET /v1/models and returns the server's model list.
   * Does NOT update the internal metadata cache.
   * Throws AiProviderError("PROVIDER_UNAVAILABLE") if server unreachable.
   */
  listServerModels(): Promise<readonly PrismMlServerModel[]>;

  /** Returns the resolved config (with defaults applied). */
  getConfig(): Readonly<PrismMlAdapterConfig>;
}
```

---

## 4. HTTP Wire Protocol

### 4.1 Endpoints used

The adapter derives a **server root** from `config.base_url` by stripping the `/v1` suffix:

```
base_url = "http://localhost:8080/v1"
server_root = "http://localhost:8080"
```

| Operation | Method | URL | Notes |
|-----------|--------|-----|-------|
| Health probe | GET | `{server_root}/health` | llama.cpp-native; not `/v1/health` |
| List models | GET | `{base_url}/models` | OpenAI-compat |
| Chat completion | POST | `{base_url}/chat/completions` | OpenAI-compat |

### 4.2 Health probe — `GET {server_root}/health`

**Request:** no body, no auth headers.

**Expected response (200 OK):**
```json
{ "status": "ok" }
```

**Other responses:**
```json
{ "status": "loading model" }   // server starting — treat as UNAVAILABLE
{ "status": "error" }           // server error — treat as UNAVAILABLE
```

**Availability logic:**

```typescript
// isAvailable() returns true only when status is exactly "ok"
const available = res.status === 200 && body.status === "ok";
```

**Timeout:** `min(config.timeout_ms, 5_000)` ms. Hard cap prevents health checks from blocking the router.

**On any network error or non-200 status:** return `false`. Never throw.

### 4.3 List models — `GET {base_url}/models`

**Request:** no body.

**Expected response (200 OK):**
```json
{
  "object": "list",
  "data": [
    {
      "id": "llama3-8b-q4_k_m",
      "object": "model",
      "created": 1717200000,
      "owned_by": "llamacpp"
    }
  ]
}
```

**Timeout:** `min(config.timeout_ms, 10_000)` ms.

**On error:** throw `AiProviderError("PROVIDER_UNAVAILABLE", "Failed to list models: <detail>")`.

### 4.4 Chat completion — `POST {base_url}/chat/completions`

**Request body:**
```json
{
  "model": "<config.model_id>",
  "messages": [
    { "role": "system", "content": "..." },
    { "role": "user",   "content": "..." }
  ],
  "temperature": 0.7,
  "max_tokens": 256,
  "stop": [],
  "stream": false
}
```

Field mapping from `CompletionRequest`:

| `CompletionRequest` field | JSON body field | Default |
|---------------------------|-----------------|---------|
| `model` | `model` | `config.model_id` if `request.model` is empty |
| `messages` | `messages` | required |
| `temperature` | `temperature` | `0.7` |
| `maxTokens` | `max_tokens` | omitted (server default) if unset |
| `stop` | `stop` | omitted if empty |
| — | `stream` | always `false` in Phase 1.2 |

**Model fallback rule:** if `request.model` is empty string or matches `"default"`, use `config.model_id`. Otherwise use `request.model` as-is.

**Expected response (200 OK):**
```json
{
  "id": "chatcmpl-abc123",
  "object": "chat.completion",
  "created": 1717200000,
  "model": "llama3-8b-q4_k_m",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "The answer is 4."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 12,
    "completion_tokens": 6,
    "total_tokens": 18
  }
}
```

**`CompletionResponse` mapping:**

| `CompletionResponse` field | Source |
|----------------------------|--------|
| `id` | `choices[0]` response id or generated UUID |
| `model` | `response.model` |
| `provider` | `config.provider_id` |
| `content` | `choices[0].message.content` |
| `usage.promptTokens` | `usage.prompt_tokens` |
| `usage.completionTokens` | `usage.completion_tokens` |
| `usage.totalTokens` | `usage.total_tokens` |
| `finishReason` | `choices[0].finish_reason` mapped to `"stop" \| "length" \| "error"` |
| `durationMs` | wall-clock from request start to response parsed |

**`finishReason` mapping:**

| Server value | Mapped value |
|---|---|
| `"stop"` | `"stop"` |
| `"length"` | `"length"` |
| anything else | `"error"` |

**Timeout:** `config.timeout_ms`.

---

## 5. Error Handling

Every error path that surfaces to the caller throws an `AiProviderError`. Health-check paths must never throw — they return `false` or `UNAVAILABLE` status silently.

### 5.1 Error matrix

| Scenario | Error code | Message pattern | Throws? |
|----------|-----------|-----------------|---------|
| Config validation fails | `INVALID_REQUEST` | `"Config.{field}: {rule}"` | Yes (at construction) |
| Server unreachable (ECONNREFUSED) | *(none — isAvailable returns false)* | — | No |
| Health check network timeout | *(none — isAvailable returns false)* | — | No |
| Health check: status `"loading model"` | *(none — isAvailable returns false)* | — | No |
| Completion request timeout | `PROVIDER_UNAVAILABLE` | `"Request to {provider_id} timed out after {ms}ms"` | Yes |
| Completion network error | `PROVIDER_UNAVAILABLE` | `"Network error: {detail}"` | Yes |
| Completion HTTP 400 | `INVALID_REQUEST` | `"Bad request: {server message}"` | Yes |
| Completion HTTP 401/403 | `PROVIDER_UNAVAILABLE` | `"Auth error: {status}"` | Yes |
| Completion HTTP 422 | `INVALID_REQUEST` | `"Unprocessable: {server message}"` | Yes |
| Completion HTTP 5xx | `COMPLETION_FAILED` | `"Server error {status}: {server message}"` | Yes |
| Response JSON parse error | `COMPLETION_FAILED` | `"Invalid JSON response from {provider_id}"` | Yes |
| `choices` array empty or missing | `COMPLETION_FAILED` | `"Empty choices in response from {provider_id}"` | Yes |
| `request.model` exceeds `max_context_tokens` (estimated) | `INVALID_REQUEST` | `"Estimated prompt exceeds max_context_tokens ({n})"` | Yes |
| `stream: true` requested | `NOT_IMPLEMENTED` | `"Streaming is not supported in Phase 1.2"` | Yes |

### 5.2 Context window pre-check

Before sending the HTTP request, the adapter estimates the prompt token count. Because exact tokenization is model-specific and not available without the model loaded locally, the adapter uses the heuristic:

```
estimatedTokens = Math.ceil(totalCharactersInAllMessages / 3.5)
```

If `estimatedTokens > config.max_context_tokens`, throw `AiProviderError("INVALID_REQUEST", ...)` immediately. This prevents timeouts on obviously oversized prompts; it does not guarantee the server will accept the request.

### 5.3 AbortController + timeout

All HTTP calls use `AbortController`:

```typescript
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
  const res = await fetchImpl(url, { signal: controller.signal, ...init });
  // ...
} catch (err) {
  if (err instanceof Error && err.name === "AbortError") {
    throw new AiProviderError("PROVIDER_UNAVAILABLE", `Request timed out after ${timeoutMs}ms`);
  }
  throw new AiProviderError("PROVIDER_UNAVAILABLE", `Network error: ${String(err)}`);
} finally {
  clearTimeout(timer);
}
```

---

## 6. Lifecycle

### 6.1 `boot()`

```
1. Validate config (should already be validated at construction — this is a guard)
2. Call GET {server_root}/health
   - If server reachable and status "ok":
       a. Set internal health to HEALTHY
       b. Call GET {base_url}/models
       c. Store PrismMlModelMetadata (serverModels from /v1/models)
       d. Emit ai.inference.model.listed event
   - If server not reachable:
       a. Set internal health to UNAVAILABLE
       b. Set metadata to null
       c. Emit ai.inference.health.checked { available: false }
       (boot() does NOT throw — server may start later)
3. Return (always resolves)
```

`boot()` never rejects. An unavailable server is a valid post-boot state. The router's `isAvailable()` gate handles this.

### 6.2 `shutdown()`

Clears internal state. Sets health to `UNKNOWN`. Always resolves.

### 6.3 `isAvailable()`

Performs a live health probe every call. Caches the last result for 10 seconds (configurable via `healthCacheTtlMs`, default `10_000`) to avoid hammering the server when the router checks all providers rapidly.

```
1. If cached result is fresh (< healthCacheTtlMs old): return cached value
2. Call GET {server_root}/health with min(timeout_ms, 5000) timeout
3. Update health state (HEALTHY | UNAVAILABLE)
4. Emit ai.inference.health.checked event
5. Cache result with timestamp
6. Return boolean
```

Never throws.

### 6.4 `getHealth()`

Returns the last cached `ModelProviderHealth` synchronously. Does not probe the server. Safe to call at any time.

---

## 7. Events

All events are published via `bus.publish(createRuntimeEvent({ ... }))` using the existing event factory from `@menog-os/event-bus`. Events are fire-and-forget (`.catch(() => {})`).

### 7.1 Event taxonomy

```
ai.inference.started
ai.inference.completed
ai.inference.failed
ai.inference.health.checked
ai.inference.model.listed
```

### 7.2 Shared envelope fields

Every `ai.inference.*` event is a `RuntimeEvent` with:

- `type`: one of the five types above
- `source`: `config.provider_id`
- `priority`: `"normal"` for `started` / `health.checked` / `model.listed`; `"high"` for `completed` / `failed`
- `correlationId`: forwarded from the `CompletionRequest.correlationId` where present

### 7.3 `ai.inference.started`

Emitted immediately before the HTTP request is sent.

```typescript
payload: {
  requestId: string;            // UUID generated per call
  providerId: string;           // config.provider_id
  model: string;                // resolved model id (after fallback)
  runtimeType: RuntimeType;     // config.runtime_type
  messageCount: number;         // request.messages.length
  estimatedPromptTokens: number; // from heuristic
  maxTokens: number | null;     // request.maxTokens ?? null
  correlationId: string | null;
}
```

### 7.4 `ai.inference.completed`

Emitted after a successful response is parsed. **This event is audited** (written to `AuditLogApi` with `decision: "ALLOW"`).

```typescript
payload: {
  requestId: string;
  providerId: string;
  model: string;
  runtimeType: RuntimeType;
  modelFormat: ModelFormat;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokensPerSecond: number;      // completionTokens / (durationMs / 1000), rounded to 2dp
  finishReason: "stop" | "length" | "error";
  correlationId: string | null;
}
```

### 7.5 `ai.inference.failed`

Emitted when `complete()` throws. **This event is audited** (`decision: "DENY"`).

```typescript
payload: {
  requestId: string;
  providerId: string;
  model: string;
  runtimeType: RuntimeType;
  durationMs: number;
  errorCode: AiProviderErrorCode;
  error: string;                // err.message
  correlationId: string | null;
}
```

### 7.6 `ai.inference.health.checked`

Emitted after every `isAvailable()` probe (live probe only — not cached hits).

```typescript
payload: {
  providerId: string;
  available: boolean;
  latencyMs: number;
  serverStatus: string | null;  // "ok" | "loading model" | "error" | null (if network error)
  error: string | null;
}
```

### 7.7 `ai.inference.model.listed`

Emitted after a successful `GET /v1/models` call (during `boot()` or explicit `listServerModels()`).

```typescript
payload: {
  providerId: string;
  models: Array<{ id: string; created: number; ownedBy: string }>;
  count: number;
}
```

---

## 8. Metrics Computation

Metrics are derived from raw response data and wall-clock timers. No external metrics library is used.

### 8.1 `durationMs`

```typescript
const startedAt = Date.now();
// ... HTTP call ...
const durationMs = Date.now() - startedAt;
```

### 8.2 `tokensPerSecond`

```typescript
const tokensPerSecond = durationMs > 0
  ? Math.round((completionTokens / (durationMs / 1000)) * 100) / 100
  : 0;
```

Rounds to 2 decimal places. If `durationMs` is 0 (instantaneous response in tests), returns `0`.

### 8.3 `estimatedPromptTokens`

```typescript
const totalChars = request.messages.reduce((n, m) => n + m.content.length, 0);
const estimatedPromptTokens = Math.ceil(totalChars / 3.5);
```

This is used only for the pre-check guard and the `ai.inference.started` event payload — it is never sent to the server.

---

## 9. Streaming Placeholder

`complete()` inspects the incoming request for a `stream` field. The `CompletionRequest` type does not include `stream`; if a caller passes it via type assertion or `as unknown`, the adapter detects it:

```typescript
// Internal only — not exported
if ((request as Record<string, unknown>)["stream"] === true) {
  throw new AiProviderError(
    "NOT_IMPLEMENTED",
    "Streaming completions are not supported in Phase 1.2. " +
    "Remove stream: true from the request or wait for Phase 2.",
  );
}
```

The standard `complete()` call always sends `stream: false` to the server. No SSE parsing code is included in Phase 1.2.

---

## 10. Test Specification

### 10.1 File location

```
packages/ai-provider/src/adapters/__tests__/prismml.test.ts
```

### 10.2 Test setup

Tests inject a mock `fetch` via `options.fetchImpl`. No real HTTP connections are made. The mock is a `vi.fn()` that returns structured `Response` objects.

```typescript
function mockFetch(status: number, body: unknown): typeof fetch {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function networkErrorFetch(): typeof fetch {
  return vi.fn().mockRejectedValue(
    Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" }),
  );
}

function timeoutFetch(): typeof fetch {
  return vi.fn().mockRejectedValue(
    Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
  );
}
```

### 10.3 Config tests

**`describe("config validation")`**

| Test | Input | Expected |
|------|-------|----------|
| accepts valid config | complete valid config | no throw |
| rejects empty provider_id | `provider_id: ""` | throws `INVALID_REQUEST` |
| rejects provider_id with spaces | `provider_id: "a b"` | throws `INVALID_REQUEST` |
| rejects base_url without /v1 suffix | `base_url: "http://localhost:8080"` | throws `INVALID_REQUEST` |
| rejects non-http base_url | `base_url: "ftp://localhost/v1"` | throws `INVALID_REQUEST` |
| rejects empty model_id | `model_id: ""` | throws `INVALID_REQUEST` |
| rejects invalid model_format | `model_format: "bin"` | throws `INVALID_REQUEST` |
| rejects timeout_ms < 1000 | `timeout_ms: 500` | throws `INVALID_REQUEST` |
| rejects timeout_ms > 600_000 | `timeout_ms: 700_000` | throws `INVALID_REQUEST` |
| rejects max_context_tokens < 512 | `max_context_tokens: 256` | throws `INVALID_REQUEST` |
| applies defaults for optional fields | minimal config + explicit defaults | `getConfig()` returns merged values |

### 10.4 Health check tests

**`describe("isAvailable")`**

| Test | Mock | Expected |
|------|------|----------|
| returns true when server responds `{ status: "ok" }` | 200 `{ status: "ok" }` | `true` |
| returns false when status is `"loading model"` | 200 `{ status: "loading model" }` | `false` |
| returns false when status is `"error"` | 200 `{ status: "error" }` | `false` |
| returns false on HTTP 503 | 503 | `false` |
| returns false on ECONNREFUSED | network error | `false` |
| returns false on timeout | AbortError | `false` |
| never throws on any failure | any error | no throw |
| emits ai.inference.health.checked with available:true | 200 ok | event emitted |
| emits ai.inference.health.checked with available:false | network error | event emitted |
| uses health cache for subsequent calls within TTL | single fetch mock | fetch called once |
| re-probes after TTL expires | two fetch mocks | fetch called twice |
| health check uses min(timeout_ms, 5000) | config.timeout_ms=120_000 | AbortController set to 5000 |

**`describe("getHealth")`**

| Test | Scenario | Expected |
|------|----------|----------|
| returns UNKNOWN before boot | no boot | `status: "UNKNOWN"` |
| returns HEALTHY after successful boot | server ok | `status: "HEALTHY", latencyMs: number` |
| returns UNAVAILABLE after failed boot | server down | `status: "UNAVAILABLE"` |
| is synchronous | — | never returns a Promise |

### 10.5 Boot tests

**`describe("boot")`**

| Test | Scenario | Expected |
|------|----------|----------|
| resolves even when server unreachable | network error | resolves (no throw) |
| calls /health then /v1/models on success | server ok | fetch called twice |
| sets metadata after successful boot | server ok + models list | `getModelMetadata()` non-null |
| metadata is null after failed boot | server down | `getModelMetadata() === null` |
| emits ai.inference.model.listed on success | server ok | event emitted with models array |
| emits ai.inference.health.checked on failure | server down | event with `available: false` |
| subsequent boot() after success is a no-op | already booted | fetch NOT called again |

### 10.6 Completion tests

**`describe("complete")`**

**Happy path:**

| Test | Input | Expected |
|------|-------|----------|
| returns CompletionResponse on 200 | valid request + mock 200 | `content`, `usage`, `provider`, `durationMs` |
| uses config.model_id when request.model is empty | `model: ""` | body sent with `config.model_id` |
| uses config.model_id when request.model is "default" | `model: "default"` | body sent with `config.model_id` |
| uses request.model when explicitly set | `model: "custom-model"` | body sent with `"custom-model"` |
| maps finish_reason "stop" correctly | `finish_reason: "stop"` | `finishReason: "stop"` |
| maps finish_reason "length" correctly | `finish_reason: "length"` | `finishReason: "length"` |
| maps unknown finish_reason to "error" | `finish_reason: "content_filter"` | `finishReason: "error"` |
| sets temperature default 0.7 | no temperature | `body.temperature === 0.7` |
| omits max_tokens when not set | no maxTokens | body has no `max_tokens` key |
| includes max_tokens when set | `maxTokens: 512` | `body.max_tokens === 512` |
| always sends stream: false | — | `body.stream === false` |
| durationMs is a positive number | — | `durationMs > 0` |
| tokensPerSecond is in event payload | — | event has `tokensPerSecond` |

**Event emission:**

| Test | Expected |
|------|----------|
| emits ai.inference.started before HTTP call | event published before fetch resolves |
| emits ai.inference.completed on success | event published with usage |
| emits ai.inference.failed on error | event published with errorCode |
| correlationId forwarded to event | request.correlationId present in both events |
| completed event has tokensPerSecond | derived from completionTokens / durationMs |

**Error handling:**

| Test | Scenario | Expected error code |
|------|----------|---------------------|
| throws PROVIDER_UNAVAILABLE on timeout | AbortError | `PROVIDER_UNAVAILABLE` |
| throws PROVIDER_UNAVAILABLE on ECONNREFUSED | network error | `PROVIDER_UNAVAILABLE` |
| throws INVALID_REQUEST on HTTP 400 | 400 response | `INVALID_REQUEST` |
| throws COMPLETION_FAILED on HTTP 500 | 500 response | `COMPLETION_FAILED` |
| throws COMPLETION_FAILED on invalid JSON | non-JSON body | `COMPLETION_FAILED` |
| throws COMPLETION_FAILED on empty choices | `choices: []` | `COMPLETION_FAILED` |
| throws INVALID_REQUEST on oversized prompt | messages totaling > max_context_tokens * 3.5 chars | `INVALID_REQUEST` |
| throws NOT_IMPLEMENTED when stream:true passed | `(req as any).stream = true` | `NOT_IMPLEMENTED` |
| emits ai.inference.failed on every error | any throw | event published |

### 10.7 listServerModels tests

**`describe("listServerModels")`**

| Test | Scenario | Expected |
|------|----------|----------|
| returns models array on 200 | valid response | `PrismMlServerModel[]` |
| maps owned_by to ownedBy | camelCase mapping | `ownedBy` field |
| throws PROVIDER_UNAVAILABLE on network error | ECONNREFUSED | throws |
| emits ai.inference.model.listed on success | 200 | event emitted |

### 10.8 Streaming placeholder test

**`describe("streaming placeholder")`**

| Test | Expected |
|------|----------|
| throws NOT_IMPLEMENTED when stream:true | `AiProviderError("NOT_IMPLEMENTED")` |
| error message mentions Phase 1.2 | message contains "Phase 1.2" |

### 10.9 Required test count

Target: **≥ 45 tests** in this file. All pass with `pnpm vitest run packages/ai-provider`.

---

## 11. Implementation Checklist

```
packages/ai-provider/src/adapters/prismml.ts
  [ ] PrismMlAdapterConfig interface
  [ ] ModelFormat and RuntimeType union types
  [ ] PRISMML_ADAPTER_DEFAULTS constant
  [ ] PrismMlServerModel interface
  [ ] PrismMlModelMetadata interface
  [ ] PrismMlAdapterApi extends ModelProviderApi
  [ ] PrismMlAdapterOptions interface
  [ ] createPrismMlAdapter() factory (validates config, returns PrismMlAdapterApi)
  [ ] Config validation (throws INVALID_REQUEST on bad input)
  [ ] boot() — health probe, model list, metadata cache, events
  [ ] shutdown() — clear state, set UNKNOWN
  [ ] isAvailable() — live probe with cache + TTL
  [ ] getHealth() — synchronous, no probe
  [ ] complete() — pre-check, HTTP call, mapping, events
  [ ] listServerModels() — GET /v1/models, events
  [ ] getModelMetadata() — returns cached metadata
  [ ] getConfig() — returns resolved config
  [ ] Streaming guard in complete()
  [ ] AbortController + timeout in all HTTP calls
  [ ] tokensPerSecond metric computation
  [ ] estimatedPromptTokens heuristic
  [ ] server_root derivation from base_url

packages/ai-provider/src/adapters/__tests__/prismml.test.ts
  [ ] Config validation: 11+ tests
  [ ] isAvailable: 10+ tests
  [ ] getHealth: 4+ tests
  [ ] boot: 7+ tests
  [ ] complete happy path: 12+ tests
  [ ] complete error handling: 9+ tests
  [ ] listServerModels: 4+ tests
  [ ] streaming placeholder: 2+ tests
```

---

## 12. Definition of Done

- [ ] `createPrismMlAdapter()` constructs and validates config synchronously
- [ ] `boot()` always resolves; sets health to `HEALTHY` or `UNAVAILABLE`
- [ ] `isAvailable()` never throws; returns `false` on any server problem
- [ ] `complete()` sends correct OpenAI-compatible JSON to `{base_url}/chat/completions`
- [ ] `complete()` maps the response to `CompletionResponse` (all 6 fields)
- [ ] `complete()` throws typed `AiProviderError` for every failure mode in §5.1
- [ ] All five `ai.inference.*` events emitted at correct lifecycle points
- [ ] `ai.inference.completed` payload includes `tokensPerSecond` (2dp)
- [ ] `stream: true` guard throws `NOT_IMPLEMENTED`
- [ ] Context window pre-check throws `INVALID_REQUEST` for oversized prompts
- [ ] Health check TTL cache prevents redundant probes within 10 seconds
- [ ] `fetchImpl` is injectable — zero real HTTP calls in tests
- [ ] ≥ 45 tests; all pass; no test makes a real network request
- [ ] TypeScript: no `any`, no `@ts-ignore`, no type assertions except the stream guard
- [ ] Module exports only what is listed in §3 (`PrismMlAdapterApi`, `PrismMlAdapterConfig`, types, factory)
- [ ] `pnpm vitest run packages/ai-provider` exits 0
