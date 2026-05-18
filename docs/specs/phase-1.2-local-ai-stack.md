# Spec: Phase 1.2 — Local AI Stack

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Feature  
**Depends on:** Phase 1 (packages through runtime-core, runtime-daemon, dashboard)

---

## 1. Problem

Phase 1 gives Menog OS a policy-governed runtime and a local dashboard. It says nothing about how agents actually call language models, synthesize speech, or invoke AI-backed capabilities. The codebase currently has no model provider layer at all.

The naive default — "just install Ollama" — creates a hard dependency on a specific runtime the user may not want, does not make the stack provider-agnostic, and blocks local-first deployments that use alternative inference backends such as PrismML / llama.cpp.

Phase 1.2 corrects this by introducing a **modular, audited, provider-agnostic AI layer** that:

- makes PrismML / Bonsai the **default local LLM path**
- makes Supertonic the **default local TTS path**
- makes Pi Agent SDK the **default agent control bridge**
- treats Ollama as an **optional fallback**, not a requirement
- emits a **structured audit event for every model call**
- exposes **AI runtime health** in the dashboard
- leaves a **typed placeholder** for future WebGPU inference

No cloud API is required for any Phase 1.2 capability.

---

## 2. Goals

| # | Goal |
|---|------|
| G-1 | Provider-agnostic completion API: callers do not reference a specific backend |
| G-2 | PrismML / llama.cpp is the default LLM provider; Ollama is optional |
| G-3 | Bonsai model registry tracks available models regardless of backend |
| G-4 | Pi Agent SDK bridge is the default agent invocation path |
| G-5 | Supertonic TTS is the default synthesis path |
| G-6 | Every model call, synthesis call, and bridge invocation emits an audit event |
| G-7 | Dashboard "AI Runtime" tab shows provider health, models, and recent AI events |
| G-8 | WebGPU inference is named and interfaced but throws `NOT_IMPLEMENTED` in Phase 1.2 |
| G-9 | All existing Phase 1 tests continue to pass without change |

---

## 3. Non-Goals

- Streaming completions (Phase 2)
- Cloud provider adapters (OpenAI, Anthropic, Gemini) — Phase 2
- In-browser inference via WebGPU — Phase 2 (interface only in 1.2)
- Fine-tuning, training, or RLHF
- Multi-modal input (images, audio input) — Phase 2
- Automatic model download or quantization

---

## 4. New Packages

All packages follow the existing monorepo conventions: `"type": "module"`, ESM-only, `moduleResolution: bundler`, Vitest tests.

```
packages/
  ai-provider/          Core interfaces, router, health monitor, adapters
  model-registry/       Bonsai model manifest registry
  tts-provider/         TTS interface + Supertonic adapter
  agent-bridge/         Pi Agent SDK bridge
  webgpu-inference/     WebGPU abstraction placeholder
```

### Dependency graph (no cycles allowed)

```
shared-types
    ↑
event-bus
    ↑
ai-provider ──────────────────┐
    ↑                         │
model-registry                │
    ↑                         │
tts-provider                  │
    ↑                         │
agent-bridge                  │
    ↑                         │
runtime-core (unchanged)      │
    ↑                         │
runtime-daemon ───────────────┘
    ↑
dashboard
```

`ai-provider` may import `event-bus` and `shared-types`. It must not import `runtime-core`, `policy-engine`, or `agent-kernel` (no upward deps).

`model-registry`, `tts-provider`, `agent-bridge` all import `ai-provider` for shared types. They must not import each other.

---

## 5. Interfaces

### 5.1 `packages/ai-provider`

#### Core types

```typescript
export type ModelKind = "llm" | "embedding";

export type ProviderStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;      // 0.0–2.0, default 0.7
  maxTokens?: number;
  stop?: readonly string[];
  correlationId?: string;
}

export interface CompletionResponse {
  readonly id: string;
  readonly model: string;
  readonly provider: string;
  readonly content: string;
  readonly usage: TokenUsage;
  readonly finishReason: "stop" | "length" | "error";
  readonly durationMs: number;
}

export interface ModelProviderHealth {
  readonly name: string;
  readonly status: ProviderStatus;
  readonly latencyMs?: number;
  readonly lastCheckedAt?: number;
  readonly error?: string;
}
```

#### `ModelProviderApi`

One implementation per backend (PrismML, OpenAI-compat, Ollama).

```typescript
export interface ModelProviderApi {
  readonly name: string;          // unique key: "prismml" | "openai-compat" | "ollama"
  readonly displayName: string;
  readonly kind: ModelKind;
  readonly priority: number;      // 1 = highest priority; used by router
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  isAvailable(): Promise<boolean>;
  getHealth(): ModelProviderHealth;
  complete(request: CompletionRequest): Promise<CompletionResponse>;
}
```

**Priority conventions:**
- `prismml` → priority `1` (default)
- `openai-compat` → priority `2`
- `ollama` → priority `10` (fallback)

#### `ModelProviderRouter`

```typescript
export interface RoutingRequest {
  preferredProvider?: string;   // name — skip if unavailable
  fallback?: boolean;           // if true, try next in priority order on failure
}

export interface ModelProviderRouter {
  register(provider: ModelProviderApi): void;
  deregister(name: string): void;
  route(request?: RoutingRequest): Promise<ModelProviderApi>;
  complete(
    request: CompletionRequest,
    routing?: RoutingRequest,
  ): Promise<CompletionResponse>;
  getDefault(): ModelProviderApi | null;
  getAll(): readonly ModelProviderApi[];
}
```

**Routing algorithm:**
1. If `preferredProvider` is set and available → use it
2. Otherwise, pick the registered provider with the lowest `priority` value that `isAvailable()`
3. If `fallback: true` and the chosen provider fails, retry with the next-priority available provider
4. If no provider is available → throw `AiProviderError("NO_PROVIDER_AVAILABLE")`

#### `AiRuntimeHealthMonitor`

```typescript
export interface AiRuntimeHealth {
  readonly overall: ProviderStatus;
  readonly providers: readonly ModelProviderHealth[];
  readonly tts: TtsProviderHealth | null;
  readonly bridge: AgentBridgeHealth | null;
  readonly webgpu: WebGpuCapabilities;
  readonly checkedAt: number;
}

export interface AiRuntimeHealthMonitor {
  readonly name: "ai-health-monitor";
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  check(): Promise<void>;                          // re-check all providers now
  getHealth(): AiRuntimeHealth;
  setProviderRouter(router: ModelProviderRouter): void;
  setTtsProvider(tts: TtsProviderApi | null): void;
  setAgentBridge(bridge: AgentBridgeApi | null): void;
  setWebGpu(webgpu: WebGpuInferenceApi | null): void;
}
```

The monitor runs a background check every 30 seconds (configurable). On health change, it emits the appropriate `ai.provider.health.*` event.

#### `AiRuntimeApi`

Unified facade passed to the daemon alongside the existing `MenogOSRuntimeApi`.

```typescript
export interface AiRuntimeOptions {
  bus: EventBusApi;
  router: ModelProviderRouter;
  modelRegistry: ModelRegistryApi;
  ttsProvider?: TtsProviderApi;       // optional — Supertonic or other
  agentBridge?: AgentBridgeApi;       // optional — Pi Agent SDK or other
  webgpu?: WebGpuInferenceApi;        // optional — always placeholder in 1.2
  healthCheckIntervalMs?: number;     // default 30_000
}

export interface AiRuntimeApi {
  readonly name: "ai-runtime";
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  getHealth(): AiRuntimeHealth;
  complete(
    request: CompletionRequest,
    routing?: RoutingRequest,
  ): Promise<CompletionResponse>;
  synthesize(request: SynthesisRequest): Promise<SynthesisResult>;
  invokeBridge(request: BridgeInvokeRequest): Promise<BridgeInvokeResponse>;
  getModelRegistry(): ModelRegistryApi;
  getProviders(): readonly ModelProviderApi[];
}

export function createAiRuntime(options: AiRuntimeOptions): AiRuntimeApi;
```

`synthesize` throws `AiProviderError("TTS_NOT_CONFIGURED")` if no TTS provider is set.  
`invokeBridge` throws `AiProviderError("BRIDGE_NOT_CONFIGURED")` if no agent bridge is set.

#### `AiProviderError`

```typescript
export const AiProviderErrorCode = {
  NO_PROVIDER_AVAILABLE: "NO_PROVIDER_AVAILABLE",
  PROVIDER_UNAVAILABLE:  "PROVIDER_UNAVAILABLE",
  COMPLETION_FAILED:     "COMPLETION_FAILED",
  TTS_NOT_CONFIGURED:    "TTS_NOT_CONFIGURED",
  TTS_FAILED:            "TTS_FAILED",
  BRIDGE_NOT_CONFIGURED: "BRIDGE_NOT_CONFIGURED",
  BRIDGE_FAILED:         "BRIDGE_FAILED",
  NOT_IMPLEMENTED:       "NOT_IMPLEMENTED",
  INVALID_REQUEST:       "INVALID_REQUEST",
} as const;

export type AiProviderErrorCode =
  (typeof AiProviderErrorCode)[keyof typeof AiProviderErrorCode];

export class AiProviderError extends Error {
  readonly code: AiProviderErrorCode;
  constructor(code: AiProviderErrorCode, message: string);
}
```

#### Adapter factories

```typescript
// PrismML / llama.cpp adapter
// Communicates with a running PrismML server via its HTTP API.
// Supports OpenAI-compatible and PrismML-native endpoints.
export interface PrismMlAdapterOptions {
  baseUrl?: string;          // default "http://127.0.0.1:8080"
  defaultModel?: string;     // default "default"
  timeoutMs?: number;        // default 60_000
  bus: EventBusApi;
}
export function createPrismMlAdapter(options: PrismMlAdapterOptions): ModelProviderApi;

// Generic OpenAI-compatible HTTP adapter
// Works with any server that implements the /v1/chat/completions endpoint.
export interface OpenAiCompatAdapterOptions {
  name?: string;             // default "openai-compat"
  displayName?: string;
  baseUrl: string;           // required — e.g. "http://127.0.0.1:11434/v1"
  apiKey?: string;           // optional — some local servers accept any value
  priority?: number;         // default 2
  timeoutMs?: number;        // default 60_000
  bus: EventBusApi;
}
export function createOpenAiCompatAdapter(
  options: OpenAiCompatAdapterOptions,
): ModelProviderApi;

// Ollama fallback adapter (optional)
// Wraps Ollama's native REST API (/api/chat).
export interface OllamaAdapterOptions {
  baseUrl?: string;          // default "http://127.0.0.1:11434"
  defaultModel?: string;     // default "llama3"
  timeoutMs?: number;        // default 120_000
  bus: EventBusApi;
}
export function createOllamaAdapter(options: OllamaAdapterOptions): ModelProviderApi;
```

---

### 5.2 `packages/model-registry`

Bonsai-compatible model manifest registry. Holds an in-memory map of `ModelManifest` objects. Does not download or manage model files — it only records what is available and where.

```typescript
export type ModelCapability =
  | "chat" | "completion" | "code" | "reasoning"
  | "embedding" | "function-calling" | "tts";

export interface ModelManifest {
  readonly id: string;               // unique across registry, e.g. "llama3-8b-q4"
  readonly name: string;             // human label
  readonly provider: string;         // ModelProviderApi.name that serves this model
  readonly kind: "llm" | "embedding" | "tts";
  readonly capabilities: readonly ModelCapability[];
  readonly parameterCount?: string;  // "7B", "13B", "70B"
  readonly quantization?: string;    // "Q4_K_M", "Q8_0", "F16"
  readonly contextWindow?: number;   // token limit
  readonly endpointUrl?: string;     // override provider default for this model
  readonly localPath?: string;       // path to .gguf or model dir on disk
  readonly tags?: readonly string[]; // free-form e.g. ["default", "fast"]
}

export interface ModelFilter {
  kind?: "llm" | "embedding" | "tts";
  provider?: string;
  capability?: ModelCapability;
  tag?: string;
}

export interface ModelRegistryApi {
  readonly name: "model-registry";
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  register(manifest: ModelManifest): void;
  deregister(id: string): void;
  get(id: string): ModelManifest | null;
  list(filter?: ModelFilter): readonly ModelManifest[];
  findByCapability(capability: ModelCapability): readonly ModelManifest[];
  getDefault(kind: "llm" | "embedding" | "tts"): ModelManifest | null;
  setDefault(kind: "llm" | "embedding" | "tts", modelId: string): void;
  getCount(): number;
}

export function createModelRegistry(options?: {
  bus?: EventBusApi;
}): ModelRegistryApi;
```

`register()` emits `ai.model.registered`. `deregister()` emits `ai.model.deregistered`. Both are fire-and-forget.

---

### 5.3 `packages/tts-provider`

```typescript
export type TtsStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface VoiceManifest {
  readonly id: string;
  readonly name: string;
  readonly language: string;            // BCP-47 e.g. "en-US"
  readonly gender?: "male" | "female" | "neutral";
  readonly sampleRate?: number;
}

export interface SynthesisRequest {
  text: string;
  voice?: string;                       // VoiceManifest.id — provider default if omitted
  speed?: number;                       // 0.5–2.0, default 1.0
  format?: "wav" | "mp3" | "ogg";      // provider default if omitted
  correlationId?: string;
}

export interface SynthesisResult {
  readonly id: string;
  readonly provider: string;
  readonly audioBuffer: Buffer;         // raw audio bytes
  readonly format: "wav" | "mp3" | "ogg";
  readonly sampleRate: number;
  readonly audioLengthMs: number;       // duration of the synthesized audio
  readonly elapsedMs: number;           // wall-clock synthesis time
}

export interface TtsProviderHealth {
  readonly name: string;
  readonly status: TtsStatus;
  readonly latencyMs?: number;
  readonly lastCheckedAt?: number;
  readonly error?: string;
}

export interface TtsProviderApi {
  readonly name: string;               // "supertonic" or other
  readonly priority: number;
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  isAvailable(): Promise<boolean>;
  getHealth(): TtsProviderHealth;
  synthesize(request: SynthesisRequest): Promise<SynthesisResult>;
  getVoices(): readonly VoiceManifest[];
}

// Supertonic TTS adapter
// Communicates with a locally running Supertonic TTS server via its HTTP API.
export interface SupertonicAdapterOptions {
  baseUrl?: string;          // default "http://127.0.0.1:8765"
  defaultVoice?: string;
  defaultFormat?: "wav" | "mp3" | "ogg";
  timeoutMs?: number;        // default 30_000
  bus?: EventBusApi;
}
export function createSupertonicAdapter(
  options?: SupertonicAdapterOptions,
): TtsProviderApi;
```

`synthesize()` emits `ai.tts.synthesized` on success, `ai.tts.failed` on error (both fire-and-forget).

---

### 5.4 `packages/agent-bridge`

The Pi Agent SDK bridge normalizes invocations so the runtime does not need to know which agent framework is in use.

```typescript
export type BridgeStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface AgentBridgeHealth {
  readonly name: string;
  readonly status: BridgeStatus;
  readonly connectedAgents: number;
  readonly latencyMs?: number;
  readonly lastCheckedAt?: number;
  readonly error?: string;
}

export interface BridgeInvokeRequest {
  agentId: string;
  action: string;
  input: unknown;
  preferredProvider?: string;   // hint to the router
  preferredModel?: string;      // hint to the router
  correlationId?: string;
}

export interface BridgeInvokeResponse {
  readonly requestId: string;
  readonly agentId: string;
  readonly action: string;
  readonly output: unknown;
  readonly providerUsed?: string;
  readonly modelUsed?: string;
  readonly durationMs: number;
  readonly tokenUsage?: TokenUsage;
}

export interface AgentBridgeApi {
  readonly name: string;              // "pi-agent-sdk" or other
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  isAvailable(): Promise<boolean>;
  getHealth(): AgentBridgeHealth;
  invoke(request: BridgeInvokeRequest): Promise<BridgeInvokeResponse>;
  getConnectedAgents(): readonly string[];
}

// Pi Agent SDK bridge factory
// Wraps the Pi Agent SDK's native client. The Pi Agent SDK must be running
// and reachable at the configured endpoint.
// Consult the Pi Agent SDK documentation for server setup.
export interface PiAgentSdkBridgeOptions {
  endpoint?: string;           // Pi Agent SDK server URL, default "http://127.0.0.1:9000"
  timeoutMs?: number;          // default 30_000
  router?: ModelProviderRouter; // if set, bridge can route model calls through Phase 1.2 stack
  bus?: EventBusApi;
}
export function createPiAgentSdkBridge(
  options?: PiAgentSdkBridgeOptions,
): AgentBridgeApi;
```

`invoke()` emits `ai.bridge.invoked` before the call and `ai.bridge.response` or `ai.bridge.failed` after.

---

### 5.5 `packages/webgpu-inference`

Placeholder only. All methods are present; `complete()` does not exist. Boot always succeeds. The implementation returns capability information gathered from `navigator.gpu` where available (Node.js context: always unsupported in Phase 1.2).

```typescript
export interface WebGpuCapabilities {
  readonly supported: boolean;          // false in Phase 1.2 server context
  readonly adapterName?: string;
  readonly vendor?: string;
  readonly maxBufferSize?: number;
  readonly features?: readonly string[];
}

export interface WebGpuInferenceApi {
  readonly name: "webgpu-inference";
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  getCapabilities(): WebGpuCapabilities;
  // complete() is intentionally absent in Phase 1.2.
  // Callers that need it must check getCapabilities().supported first.
}

export function createWebGpuInference(): WebGpuInferenceApi;
```

---

## 6. Audit Events (AI layer)

All AI events are published to `EventBusApi`. Types that should also be persisted to `AuditLogApi` are marked **[audited]**.

### Event taxonomy

```
ai.provider.call.started        payload: { provider, model, messageCount, correlationId }
ai.provider.call.completed  [audited] payload: { provider, model, durationMs, usage, finishReason }
ai.provider.call.failed     [audited] payload: { provider, model, error, durationMs }
ai.provider.health.degraded     payload: { provider, previousStatus, newStatus }
ai.provider.health.recovered    payload: { provider, latencyMs }
ai.provider.unavailable     [audited] payload: { provider, error }
ai.model.registered             payload: { id, name, provider, kind }
ai.model.deregistered           payload: { id }
ai.tts.synthesized          [audited] payload: { provider, voice, audioLengthMs, elapsedMs }
ai.tts.failed               [audited] payload: { provider, error }
ai.bridge.invoked               payload: { bridge, agentId, action, correlationId }
ai.bridge.response          [audited] payload: { bridge, agentId, action, durationMs, modelUsed }
ai.bridge.failed            [audited] payload: { bridge, agentId, action, error, durationMs }
```

### Audit decision mapping

| Event | Audit decision |
|-------|---------------|
| `ai.provider.call.completed` | `ALLOW` |
| `ai.provider.call.failed` | `DENY` |
| `ai.provider.unavailable` | `DENY` |
| `ai.tts.synthesized` | `ALLOW` |
| `ai.tts.failed` | `DENY` |
| `ai.bridge.response` | `ALLOW` |
| `ai.bridge.failed` | `DENY` |

Actor is always `"ai-runtime"`. Resource is `"provider:{name}"`, `"tts:{provider}"`, or `"bridge:{name}:agent:{agentId}"`.

---

## 7. HTTP API Additions

New routes added to `apps/runtime-daemon`. All existing routes are unchanged. `aiRuntime` is optional in `AppOptions`; if absent, all `/ai/*` routes return `503 Service Unavailable`.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/ai/health` | Overall AI runtime health |
| GET | `/ai/providers` | List providers + per-provider health |
| GET | `/ai/models` | List registered models from Bonsai registry |
| POST | `/ai/models/register` | Register a model manifest |
| DELETE | `/ai/models/:id` | Deregister a model |
| POST | `/ai/complete` | Route a completion through the provider router |
| GET | `/ai/tts/voices` | List available TTS voices |
| POST | `/ai/tts/synthesize` | Synthesize text (returns audio as base64 or binary) |
| POST | `/ai/bridge/invoke` | Invoke an agent via the bridge |

### Request/response shapes

**`POST /ai/complete`**
```json
{
  "model": "llama3-8b-q4",
  "messages": [
    { "role": "system", "content": "You are a helpful assistant." },
    { "role": "user", "content": "What is 2 + 2?" }
  ],
  "temperature": 0.7,
  "maxTokens": 256,
  "preferredProvider": "prismml",
  "fallback": true,
  "correlationId": "cor_abc123"
}
```
Response: `CompletionResponse` (200) or `{ error, code }` (4xx/503).

**`POST /ai/tts/synthesize`**
```json
{
  "text": "Hello, world.",
  "voice": "en-default",
  "speed": 1.0,
  "format": "wav"
}
```
Response: `{ id, provider, format, audioBase64, audioLengthMs, elapsedMs }` (200).

**`POST /ai/bridge/invoke`**
```json
{
  "agentId": "test_agent",
  "action": "summarize",
  "input": { "text": "Menog OS is a local-first runtime..." },
  "preferredProvider": "prismml",
  "correlationId": "cor_xyz789"
}
```
Response: `BridgeInvokeResponse` (200) or `{ error, code }` (4xx/503).

---

## 8. Dashboard Additions

A new **"AI Runtime"** tab is added between "Events" and "Policy" in the navigation.

### 8.1 AI Runtime view sections

**Provider Health panel**  
- One card per registered provider
- Card shows: name, status badge (HEALTHY / DEGRADED / UNAVAILABLE / UNKNOWN), last latency, last checked timestamp
- PrismML card is always shown first; Ollama card shows "(optional)" label
- Refresh button re-fetches `GET /ai/health`

**Model Registry table**  
- Columns: Model ID, Name, Provider, Kind, Capabilities, Context Window, Quantization
- Source: `GET /ai/models`
- Empty state: "No models registered. POST /ai/models/register to add one."

**TTS Status card**  
- Shows Supertonic provider health (same shape as provider health card)
- Inline synthesizer: text input → "Synthesize" button → plays audio via `<audio>` element
- Source: `GET /ai/tts/voices` for voice selector; `POST /ai/tts/synthesize` for playback

**Bridge Status card**  
- Shows Pi Agent SDK bridge health
- Shows connected agent count
- Inline invoke form: agentId, action, JSON input → "Invoke" button → result JSON output

**WebGPU Status card**  
- Shows `{ supported: false, reason: "Server-side context" }` in Phase 1.2
- Greyed-out placeholder with note: "WebGPU inference available in Phase 2 (browser context)"

### 8.2 New API client functions

Added to `apps/dashboard/src/api.ts`:

```typescript
export const fetchAiHealth = (): Promise<AiRuntimeHealth>
export const fetchAiProviders = (): Promise<{ providers: ModelProviderHealth[] }>
export const fetchAiModels = (): Promise<{ models: ModelManifest[] }>
export const registerAiModel = (manifest: ModelManifest): Promise<ModelManifest>
export const aiComplete = (req: AiCompleteInput): Promise<CompletionResponse>
export const fetchTtsVoices = (): Promise<{ voices: VoiceManifest[] }>
export const aiSynthesize = (req: SynthesisInput): Promise<AiSynthesisResult>
export const aiBridgeInvoke = (req: BridgeInvokeInput): Promise<BridgeInvokeResponse>
```

---

## 9. Acceptance Criteria

### AC-1: Local Bonsai endpoint can be registered

- `POST /ai/models/register` with a valid `ModelManifest` returns `201`
- `GET /ai/models` returns the registered model
- Dashboard Model Registry table shows the model
- `ai.model.registered` event appears in `GET /events`

**Test:** Integration test "AI Runtime — model registry" describe block.

---

### AC-2: Pi Agent SDK can call the local provider

- `POST /ai/bridge/invoke` routes through the bridge and returns a `BridgeInvokeResponse`
- The response includes `providerUsed` matching the registered PrismML adapter
- `ai.bridge.invoked` and `ai.bridge.response` events appear in `GET /events`
- `ai.bridge.response` record appears in `GET /audit`

**Test:** Integration test with a mock bridge adapter confirming event emission and routing.  
**Note:** The Pi Agent SDK server is external; integration tests use a mock `AgentBridgeApi` implementation.

---

### AC-3: Supertonic adapter can synthesize text locally

- `POST /ai/tts/synthesize` returns `200` with `audioBase64` when Supertonic is available
- When Supertonic is unavailable, returns `503` with `{ code: "TTS_NOT_CONFIGURED" }` or `{ code: "PROVIDER_UNAVAILABLE" }`
- `ai.tts.synthesized` appears in `GET /events` and `GET /audit` after success
- Dashboard TTS card shows HEALTHY status when Supertonic is reachable

**Test:** Integration test with a mock `TtsProviderApi` that returns a fixed buffer.  
**Note:** The Supertonic server is external; integration tests mock the adapter.

---

### AC-4: Dashboard shows model provider health

- `GET /ai/health` returns `{ overall, providers, tts, bridge, webgpu, checkedAt }`
- Dashboard "AI Runtime" tab renders without error when daemon has no AI providers configured (empty state)
- Dashboard shows per-provider status cards when providers are registered
- Dashboard shows PrismML as default and Ollama as optional

**Test:** Dashboard component tests with mocked `fetchAiHealth`.

---

### AC-5: Runtime remains provider-agnostic

- Callers use `AiRuntimeApi.complete()` — they do not import or reference `createPrismMlAdapter` directly
- Swapping the default provider requires only changing the factory call in `main.ts` — no route, test, or dashboard code changes
- `ModelProviderRouter.complete()` works identically regardless of which adapters are registered
- Adding a new adapter requires implementing `ModelProviderApi` and calling `router.register()` — no other changes

**Test:** Unit test that registers a `vi.fn()` mock adapter, confirms router calls it, and confirms audit events are emitted.

---

### AC-6: Every model call emits an audit event

- Every call through `AiRuntimeApi.complete()` emits `ai.provider.call.started` and either `ai.provider.call.completed` or `ai.provider.call.failed`
- `ai.provider.call.completed` and `ai.provider.call.failed` are persisted to the audit log (`[audited]` events)
- `GET /audit` includes the audit records after a completion call
- Audit records include `actor: "ai-runtime"`, `resource: "provider:{name}"`, and the verdict

**Test:** Unit test asserting event emission sequence; integration test checking `GET /audit` after `POST /ai/complete`.

---

### AC-7: Existing Phase 1 tests still pass

- `pnpm phase1:test` exits 0 with all 257 existing tests passing after Phase 1.2 packages are added
- `AppOptions.aiRuntime` is optional — existing `app.test.ts` and `integration.test.ts` do not pass it and continue to work
- No existing package imports any Phase 1.2 package

---

## 10. Package Specifications

### 10.1 `packages/ai-provider`

```
src/
  index.ts          All exports
  types.ts          ChatMessage, TokenUsage, CompletionRequest, CompletionResponse, etc.
  errors.ts         AiProviderError, AiProviderErrorCode
  router.ts         createModelProviderRouter()
  health-monitor.ts createAiRuntimeHealthMonitor()
  runtime.ts        createAiRuntime()
  adapters/
    prismml.ts      createPrismMlAdapter()
    openai-compat.ts createOpenAiCompatAdapter()
    ollama.ts       createOllamaAdapter()
  __tests__/
    router.test.ts
    runtime.test.ts
    adapters/
      prismml.test.ts
      openai-compat.test.ts
      ollama.test.ts
```

`package.json` dependencies:
- `@menog-os/event-bus: workspace:*`
- `@menog-os/shared-types: workspace:*`

### 10.2 `packages/model-registry`

```
src/
  index.ts          All exports + createModelRegistry()
  types.ts          ModelManifest, ModelFilter, ModelCapability, ModelRegistryApi
  __tests__/
    model-registry.test.ts
```

Dependencies:
- `@menog-os/event-bus: workspace:*`

### 10.3 `packages/tts-provider`

```
src/
  index.ts          All exports
  types.ts          SynthesisRequest, SynthesisResult, VoiceManifest, TtsProviderApi, etc.
  adapters/
    supertonic.ts   createSupertonicAdapter()
  __tests__/
    tts-provider.test.ts
```

Dependencies:
- `@menog-os/event-bus: workspace:*`

### 10.4 `packages/agent-bridge`

```
src/
  index.ts          All exports
  types.ts          BridgeInvokeRequest, BridgeInvokeResponse, AgentBridgeApi, etc.
  bridges/
    pi-agent-sdk.ts createPiAgentSdkBridge()
  __tests__/
    agent-bridge.test.ts
```

Dependencies:
- `@menog-os/event-bus: workspace:*`
- `@menog-os/ai-provider: workspace:*` (for `ModelProviderRouter`, `TokenUsage`)

### 10.5 `packages/webgpu-inference`

```
src/
  index.ts          createWebGpuInference(), WebGpuInferenceApi, WebGpuCapabilities
  __tests__/
    webgpu-inference.test.ts
```

No external dependencies.

---

## 11. Test Strategy

### Unit tests (per package)

**`ai-provider`** — `router.test.ts`:
- Registers two mock providers; confirms router picks lowest priority
- Confirms router falls back when primary throws
- Confirms `NO_PROVIDER_AVAILABLE` error when all unavailable
- Confirms `ai.provider.call.started` / `completed` events emitted
- Confirms audit record written on `[audited]` events

**`ai-provider`** — `adapters/openai-compat.test.ts`:
- Mocks HTTP fetch; confirms request shape matches OpenAI `/v1/chat/completions`
- Confirms response mapped to `CompletionResponse`
- Confirms `isAvailable()` returns false when server not reachable

**`model-registry`** — `model-registry.test.ts`:
- Register / deregister / get / list / findByCapability
- Confirms `ai.model.registered` event emitted
- Confirms `getDefault()` returns null when no default set

**`tts-provider`** — `tts-provider.test.ts`:
- Mock HTTP server returns audio buffer; confirms `SynthesisResult` shape
- Confirms `ai.tts.synthesized` event emitted
- Confirms `isAvailable()` returns false when Supertonic not reachable

**`agent-bridge`** — `agent-bridge.test.ts`:
- Mock bridge implementation; confirms `invoke()` emits events
- Confirms `BridgeInvokeResponse` shape
- Confirms `ai.bridge.failed` event on error

**`webgpu-inference`** — `webgpu-inference.test.ts`:
- `getCapabilities()` returns `{ supported: false }`
- `boot()` and `shutdown()` resolve without error

### Integration tests (runtime-daemon)

New file: `apps/runtime-daemon/src/__tests__/integration-ai.test.ts`

Uses mock implementations of `ModelProviderApi`, `TtsProviderApi`, `AgentBridgeApi` to avoid external dependencies. The stack is wired with `createAiRuntime({ router, modelRegistry, ttsProvider, agentBridge })`.

Key scenarios:
- `GET /ai/health` — all components healthy
- `POST /ai/models/register` → `GET /ai/models` — registry round-trip
- `POST /ai/complete` → ALLOW audit record → `GET /audit`
- `POST /ai/complete` with unavailable provider → fallback → success
- `POST /ai/tts/synthesize` → audio response → ALLOW audit record
- `POST /ai/bridge/invoke` → `BridgeInvokeResponse` → audit record
- `/ai/*` routes return 503 when `aiRuntime` absent from `AppOptions`

### Dashboard component tests

New file (or additions to `dashboard.test.tsx`):
- Renders "AI Runtime" nav tab
- `GET /ai/health` called on mount; provider cards rendered
- Model registry table shows registered models
- TTS synthesizer form submits and shows audio player on success
- Bridge invoke form submits and shows JSON output

---

## 12. Configuration

Phase 1.2 introduces no config files. All configuration is passed as options to factory functions, or read from environment variables as a fallback:

| Env var | Default | Used by |
|---------|---------|---------|
| `MENOG_OS_PRISMML_URL` | `http://127.0.0.1:8080` | PrismML adapter |
| `MENOG_OS_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama adapter |
| `MENOG_OS_SUPERTONIC_URL` | `http://127.0.0.1:8765` | Supertonic adapter |
| `MENOG_OS_PI_AGENT_ENDPOINT` | `http://127.0.0.1:9000` | Pi Agent SDK bridge |
| `MENOG_OS_AI_HEALTH_INTERVAL_MS` | `30000` | Health monitor |

---

## 13. Implementation Notes

### Adapter HTTP strategy

Both PrismML and Supertonic are expected to expose HTTP servers. The adapters communicate via `fetch()` (Node.js 18+ built-in). No native bindings are used in Phase 1.2. This means:

- PrismML / llama.cpp must be started separately (`./server -m model.gguf --port 8080`)
- Supertonic TTS must be started separately
- Pi Agent SDK must be started separately
- All external processes are optional — if absent, `isAvailable()` returns false and health shows `UNAVAILABLE`

**Important:** The exact HTTP API shapes for PrismML, Supertonic, and Pi Agent SDK must be verified against their current documentation at implementation time. The adapter code is the integration point — the interfaces in this spec are stable; the HTTP wire format inside each adapter is an implementation detail.

### OpenAI-compat adapter

The `openai-compat` adapter is the most portable adapter. It works with:
- PrismML server (if it exposes OpenAI-compatible endpoints)
- LM Studio local server
- llama.cpp server with `--api-key` flag
- Any server implementing `POST /v1/chat/completions`

If PrismML's HTTP API is OpenAI-compatible, `createPrismMlAdapter` may internally delegate to `createOpenAiCompatAdapter` with `baseUrl` set to the PrismML server.

### Ollama as optional fallback

Ollama's native API (`POST /api/chat`) differs from OpenAI's. The `createOllamaAdapter` wraps this translation. To use Ollama as an OpenAI-compatible endpoint instead (Ollama supports this via `/v1/chat/completions`), use `createOpenAiCompatAdapter({ baseUrl: "http://127.0.0.1:11434/v1" })` instead.

### Audit wiring

The `AiRuntimeApi` receives an `AuditLogApi` via its options if audit persistence is desired. If not provided, audit events are still emitted to the bus but not written to SQLite. The daemon `main.ts` passes the existing `auditLog` to both the existing runtime and the AI runtime.

### WebGPU note

`WebGpuInferenceApi` is defined and exported in Phase 1.2 so that future code can type-check against it. In Phase 1.2, the implementation always reports `supported: false`. The interface is designed to support a `complete()` method in Phase 2 without breaking changes: callers check `getCapabilities().supported` before calling `complete()`.

---

## 14. Definition of Done

- [ ] All 5 new packages scaffold with `package.json`, `tsconfig.json`, `src/index.ts`, `src/__tests__/`
- [ ] All interfaces from §5 are exported from their respective packages
- [ ] `createAiRuntime()` boots and shuts down cleanly
- [ ] `ModelProviderRouter` picks the lowest-priority available provider
- [ ] Router emits `ai.provider.call.started` and `ai.provider.call.completed` on every call
- [ ] `[audited]` events produce records in `AuditLogApi` (verified via `GET /audit`)
- [ ] `ModelRegistry` register/deregister/list/getDefault work and emit events
- [ ] Supertonic adapter: `isAvailable()` returns false when server not reachable
- [ ] Pi Agent SDK bridge: `invoke()` emits `ai.bridge.invoked` + `ai.bridge.response`
- [ ] WebGPU: `getCapabilities()` returns `{ supported: false }`, boot/shutdown are no-ops
- [ ] All 11 new HTTP routes registered in `apps/runtime-daemon/src/app.ts`
- [ ] `/ai/*` routes return 503 when `aiRuntime` is not configured
- [ ] Dashboard "AI Runtime" tab renders (with empty state when no providers)
- [ ] `pnpm phase1:test` exits 0 (all 257 existing tests still pass)
- [ ] New package tests pass (target: ≥ 80 new tests across 5 packages)
- [ ] `pnpm phase1:build` exits 0 with no TypeScript errors
- [ ] `README.md` updated to mention the AI stack and new env vars
