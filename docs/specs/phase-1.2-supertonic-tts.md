# Spec: Supertonic TTS Adapter

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `packages/tts-provider`  
**Entry point:** `packages/tts-provider/src/adapters/supertonic.ts`  
**Interface defined in:** `packages/tts-provider/src/index.ts`

---

## 1. Responsibility

The Supertonic TTS Adapter wraps a locally running Supertonic text-to-speech server and exposes it through the provider-agnostic `TtsProviderApi` interface. It is the **default local TTS path** in Menog OS Phase 1.2.

The adapter:

1. Validates and stores its configuration at construction time
2. Probes the server health endpoint during `boot()` and on `isAvailable()` calls
3. Queries `GET /v1/voices` to discover available voice models
4. Sends `POST /v1/synthesize` to generate audio, receives binary audio bytes, and writes them to the configured output directory
5. Generates a unique, deterministic output file path for every synthesis request
6. Emits structured `tts.synthesis.*` events on every operation
7. Enforces **privacy mode**: when a request is marked private, the source text is replaced with `"[PRIVATE]"` in all events, logs, and audit records — synthesis itself is unaffected
8. Accepts injectable `fetchImpl` and `audioWriter` callbacks so tests never touch the network or file system

The adapter does **not**:

- Stream audio bytes to the caller (Phase 2)
- Perform speech-to-text / transcription
- Start or stop the Supertonic server process
- Upload audio to any remote service
- Implement multi-speaker mixing or voice cloning

**Phase 1.2 guarantee:** no audio bytes and no prompt text leave the local machine. The adapter enforces this by construction (no remote endpoints, no cloud auth fields in config).

---

## 2. TtsProviderApi Interface

The base interface is defined in `packages/tts-provider/src/index.ts` and implemented by all TTS adapters (Supertonic in Phase 1.2; others in Phase 2).

```typescript
// packages/tts-provider/src/index.ts

export type TtsProviderStatus = "UNKNOWN" | "HEALTHY" | "UNAVAILABLE" | "DEGRADED";

export interface TtsProviderHealth {
  status: TtsProviderStatus;
  latencyMs?: number;
  checkedAt?: number;
  voiceCount?: number;
  error?: string;
}

export type TtsOutputFormat = "wav" | "mp3" | "ogg" | "pcm";

export interface TtsPrivacyContext {
  /**
   * If true, the text content of this request must not appear in events,
   * audit records, or any log output. Synthesis proceeds normally.
   */
  private: boolean;
  /**
   * Optional human label logged in place of the text when private is true.
   * Example: "agent-memory-narration". Defaults to "[PRIVATE]".
   */
  request_label?: string;
}

export interface TtsRequest {
  text: string;
  voice_id?: string;
  language?: string;
  /** Playback speed multiplier. Range: 0.5–2.0. Default: 1.0. */
  speed?: number;
  output_format?: TtsOutputFormat;
  /** Privacy classification for this request. */
  policy_context?: TtsPrivacyContext;
  /** Forwarded to event correlationId. */
  correlationId?: string;
}

export interface TtsVoiceMetadata {
  readonly voice_id: string;
  readonly name: string;
  readonly language: string;
  readonly accent?: string;
  readonly gender?: "male" | "female" | "neutral";
  readonly description?: string;
}

export interface TtsSynthesisResult {
  readonly synthesis_id: string;     // "synth_" prefixed unique id
  readonly audio_path: string;       // absolute path to the written audio file
  readonly audio_duration_ms: number; // duration of the synthesized audio
  readonly characters: number;        // character count of input text
  readonly voice_id: string;
  readonly language: string;
  readonly output_format: TtsOutputFormat;
  readonly synthesis_duration_ms: number; // wall-clock time from request to file written
  readonly provider: string;          // config.provider_id
  readonly private: boolean;          // true if privacy mode was active for this request
}

export interface TtsProviderApi {
  readonly name: string;
  readonly displayName: string;
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  isAvailable(): Promise<boolean>;
  getHealth(): TtsProviderHealth;
  synthesize(request: TtsRequest): Promise<TtsSynthesisResult>;
  listVoices(): Promise<readonly TtsVoiceMetadata[]>;
}

export class TtsProviderError extends Error {
  readonly code: TtsProviderErrorCode;
  constructor(code: TtsProviderErrorCode, message: string) {
    super(message);
    this.name = "TtsProviderError";
    this.code = code;
  }
}

export const TtsProviderErrorCode = {
  INVALID_CONFIG:       "INVALID_CONFIG",
  PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
  SYNTHESIS_FAILED:     "SYNTHESIS_FAILED",
  VOICE_NOT_FOUND:      "VOICE_NOT_FOUND",
  WRITE_FAILED:         "WRITE_FAILED",
  NOT_IMPLEMENTED:      "NOT_IMPLEMENTED",
} as const;

export type TtsProviderErrorCode =
  (typeof TtsProviderErrorCode)[keyof typeof TtsProviderErrorCode];
```

---

## 3. Adapter Configuration

### 3.1 Config type

```typescript
// packages/tts-provider/src/adapters/supertonic.ts

export interface SupertonicAdapterConfig {
  /**
   * Unique identifier for this provider instance.
   * Appears as `source` in emitted events and as `provider` in synthesis results.
   */
  provider_id: string;

  /**
   * Base URL of the Supertonic server's API, including the /v1 path segment.
   * Must be a local address in Phase 1.2 — no external hosts permitted.
   * Default: "http://localhost:8880/v1"
   */
  base_url: string;

  /**
   * Voice ID used when the synthesis request does not specify one.
   * Must match a voice_id returned by GET /v1/voices.
   */
  default_voice_id: string;

  /**
   * BCP 47 language tag used as default. Example: "en-US".
   */
  default_language: string;

  /**
   * Per-request HTTP timeout in milliseconds.
   * Synthesis requests use this value. Health checks use min(timeout_ms, 5000).
   * Default: 30_000
   */
  timeout_ms: number;

  /**
   * Absolute path to the directory where synthesized audio files are written.
   * The directory must exist; the adapter does not create it.
   * Default: system temp directory + "/menog-os-tts"
   */
  output_dir: string;

  /**
   * Default audio output format when the request does not specify one.
   * Default: "wav"
   */
  default_output_format: TtsOutputFormat;

  /**
   * Global privacy flag. When true, ALL synthesis requests are treated as
   * private regardless of the individual request's policy_context.
   * Text content never appears in events or logs when this is true.
   * Default: false
   */
  privacy_mode: boolean;
}
```

### 3.2 Defaults

```typescript
export const SUPERTONIC_ADAPTER_DEFAULTS = {
  base_url:              "http://localhost:8880/v1",
  default_voice_id:      "supertonic-default",
  default_language:      "en-US",
  timeout_ms:            30_000,
  default_output_format: "wav" as TtsOutputFormat,
  privacy_mode:          false,
} as const;
```

### 3.3 Config validation rules

All validation runs at construction time inside `createSupertonicAdapter()`. Throws `TtsProviderError("INVALID_CONFIG", ...)` synchronously.

| Field | Rule |
|-------|------|
| `provider_id` | Non-empty string; no whitespace |
| `base_url` | Non-empty; starts with `http://` or `https://`; ends with `/v1` |
| `default_voice_id` | Non-empty string |
| `default_language` | Non-empty string |
| `timeout_ms` | Integer ≥ 1_000 and ≤ 300_000 |
| `output_dir` | Non-empty string |
| `default_output_format` | One of `"wav"`, `"mp3"`, `"ogg"`, `"pcm"` |

### 3.4 Factory

```typescript
export interface SupertonicAdapterOptions {
  config: SupertonicAdapterConfig;
  bus?: EventBusApi;
  /**
   * Injectable fetch implementation. Defaults to globalThis.fetch.
   * Pass a mock in tests to avoid real HTTP calls.
   */
  fetchImpl?: typeof fetch;
  /**
   * Injectable audio file writer. Defaults to Node's fs/promises.writeFile.
   * Signature: (path: string, data: Uint8Array) => Promise<void>
   * Pass a mock in tests to avoid real disk writes.
   */
  audioWriter?: AudioWriterFn;
}

export type AudioWriterFn = (path: string, data: Uint8Array) => Promise<void>;

export function createSupertonicAdapter(
  options: SupertonicAdapterOptions,
): SupertonicAdapterApi;
```

### 3.5 Extended interface

```typescript
export interface SupertonicAdapterApi extends TtsProviderApi {
  /** Returns voice metadata discovered during boot(), or null if not yet booted. */
  getVoiceCache(): readonly TtsVoiceMetadata[] | null;
  /** Returns the resolved config (with defaults applied). */
  getConfig(): Readonly<SupertonicAdapterConfig>;
}
```

---

## 4. HTTP Wire Protocol

### 4.1 Server root derivation

The adapter derives a **server root** by stripping `/v1` from `config.base_url`, following the same pattern as the PrismML adapter:

```
base_url    = "http://localhost:8880/v1"
server_root = "http://localhost:8880"
```

### 4.2 Endpoints

| Operation | Method | URL | Notes |
|-----------|--------|-----|-------|
| Health probe | GET | `{server_root}/health` | Returns `{ "status": "ok" }` |
| List voices | GET | `{base_url}/voices` | Returns voice list JSON |
| Synthesize | POST | `{base_url}/synthesize` | Returns binary audio bytes |

### 4.3 Health probe — `GET {server_root}/health`

Identical pattern to the PrismML adapter:

- **Expected 200 OK:** `{ "status": "ok" }` → available
- **Any other status or HTTP error:** unavailable
- **Timeout:** `min(config.timeout_ms, 5_000)` ms
- **Never throws** — returns `false` on any error

### 4.4 List voices — `GET {base_url}/voices`

**Expected response (200 OK):**
```json
{
  "voices": [
    {
      "voice_id": "supertonic-default",
      "name": "Supertonic Default",
      "language": "en-US",
      "gender": "neutral"
    },
    {
      "voice_id": "bonsai-voice-1",
      "name": "Bonsai Voice 1",
      "language": "en-US",
      "accent": "american",
      "gender": "female"
    }
  ]
}
```

**Timeout:** `min(config.timeout_ms, 10_000)` ms.  
**On error:** throws `TtsProviderError("PROVIDER_UNAVAILABLE", "Failed to list voices: <detail>")`.

### 4.5 Synthesize — `POST {base_url}/synthesize`

**Request body:**
```json
{
  "text": "Hello world, this is Menog OS.",
  "voice_id": "supertonic-default",
  "language": "en-US",
  "speed": 1.0,
  "output_format": "wav"
}
```

Field mapping from `TtsRequest`:

| `TtsRequest` field | JSON body field | Fallback |
|--------------------|-----------------|---------|
| `text` | `text` | required |
| `voice_id` | `voice_id` | `config.default_voice_id` |
| `language` | `language` | `config.default_language` |
| `speed` | `speed` | `1.0` |
| `output_format` | `output_format` | `config.default_output_format` |

**Expected response (200 OK):** binary audio bytes  
Content-Type: `audio/wav` / `audio/mpeg` / `audio/ogg` / `audio/pcm`

**Response headers used:**
```
X-Synthesis-Id: synth_abc123
X-Audio-Duration-Ms: 2500
X-Characters: 30
```

If these headers are absent, the adapter falls back to:
- `synthesis_id`: generated locally via `createId("synth")`
- `audio_duration_ms`: `0` (unknown)
- `characters`: `request.text.length`

**Timeout:** `config.timeout_ms`.

---

## 5. Output File Management

For every synthesis request the adapter generates a unique output path:

```typescript
const synthesis_id = response.headers.get("X-Synthesis-Id") ?? createId("synth");
const ext = outputFormat; // "wav", "mp3", "ogg", "pcm"
const filename = `${synthesis_id}.${ext}`;
const audio_path = path.join(config.output_dir, filename);
```

The adapter then calls `audioWriter(audio_path, audioBytes)`. If the write fails, the adapter throws `TtsProviderError("WRITE_FAILED", ...)`.

The audio file at `audio_path` is the property of the caller. The adapter does not delete, move, or read it after writing.

---

## 6. Privacy Mode

### 6.1 Determining whether a request is private

A synthesis request is treated as **private** when either of the following is true:

```
isPrivate = config.privacy_mode === true
         || request.policy_context?.private === true
```

### 6.2 Effect on event payloads

When `isPrivate` is true, the `text` field in all emitted events is replaced with the value of `request.policy_context?.request_label ?? "[PRIVATE]"`.

The following fields are **never redacted** (they are not content):
- `synthesis_id`
- `audio_path` (a local file reference, not the content)
- `voice_id`, `language`, `output_format`
- `characters` (character count, not the characters themselves)
- `synthesis_duration_ms`

### 6.3 Effect on synthesis result

`TtsSynthesisResult.private` is set to `true` when privacy mode was active. This allows downstream consumers to display or store the result appropriately.

### 6.4 Audit log behaviour

Privacy-mode requests must never write the text to `AuditLogApi`. The `reason` field in any audit record for a private request must use the request label or `"[PRIVATE]"`.

---

## 7. Error Handling

| Scenario | Error code | Throws? |
|----------|-----------|---------|
| Config validation failure | `INVALID_CONFIG` | Yes (at construction) |
| Server unreachable (ECONNREFUSED) | `PROVIDER_UNAVAILABLE` | No (from isAvailable) |
| Health check timeout | — | No (returns false) |
| Synthesize: request timeout | `PROVIDER_UNAVAILABLE` | Yes |
| Synthesize: network error | `PROVIDER_UNAVAILABLE` | Yes |
| Synthesize: HTTP 400 | `INVALID_CONFIG` | Yes |
| Synthesize: HTTP 404 (voice not found) | `VOICE_NOT_FOUND` | Yes |
| Synthesize: HTTP 5xx | `SYNTHESIS_FAILED` | Yes |
| Synthesize: empty audio response | `SYNTHESIS_FAILED` | Yes |
| Audio file write failure | `WRITE_FAILED` | Yes |
| listVoices: network error | `PROVIDER_UNAVAILABLE` | Yes |

All HTTP calls use `AbortController` with the configured timeout, following the same pattern as the PrismML adapter (`min(timeout_ms, 5000)` for health; `timeout_ms` for synthesis).

---

## 8. Lifecycle

### 8.1 `boot()`

```
1. Probe GET {server_root}/health
   - If available (status "ok"):
       a. Set health to HEALTHY
       b. Call GET {base_url}/voices
       c. Cache voice list internally
       d. Emit tts.voice.listed event
   - If not available:
       a. Set health to UNAVAILABLE
       b. Set voice cache to null
       c. Emit tts.health.checked { available: false }
2. Return (always resolves — boot failure is not fatal)
```

### 8.2 `shutdown()`

Clears voice cache and health state. Sets health to UNKNOWN. Always resolves.

### 8.3 `isAvailable()`

Same TTL-caching pattern as PrismML adapter: 10-second cache, live probe on miss. Never throws.

---

## 9. Events

All events are fire-and-forget (`bus.publish(...).catch(() => {})`). Source is `config.provider_id`. Priority is `"normal"` for lifecycle events, `"high"` for completed/failed.

### 9.1 Event taxonomy

```
tts.synthesis.started      → before HTTP call
tts.synthesis.completed    → after audio written to disk   [audited]
tts.synthesis.failed       → after synthesis error         [audited]
tts.voice.listed           → after successful GET /voices
tts.health.checked         → after availability probe
```

### 9.2 `tts.synthesis.started`

```typescript
payload: {
  synthesis_id: string;
  provider_id: string;
  voice_id: string;
  language: string;
  output_format: TtsOutputFormat;
  characters: number;
  speed: number;
  text: string;           // "[PRIVATE]" or label if private
  private: boolean;
  correlationId: string | null;
}
```

### 9.3 `tts.synthesis.completed`

Audited: written to `AuditLogApi` with `decision: "ALLOW"`.

```typescript
payload: {
  synthesis_id: string;
  provider_id: string;
  voice_id: string;
  language: string;
  output_format: TtsOutputFormat;
  audio_path: string;
  audio_duration_ms: number;
  characters: number;
  synthesis_duration_ms: number;
  text: string;           // "[PRIVATE]" or label if private
  private: boolean;
  correlationId: string | null;
}
```

### 9.4 `tts.synthesis.failed`

Audited: written to `AuditLogApi` with `decision: "DENY"`.

```typescript
payload: {
  synthesis_id: string;
  provider_id: string;
  voice_id: string;
  text: string;           // "[PRIVATE]" or label if private
  private: boolean;
  error_code: TtsProviderErrorCode;
  error: string;
  synthesis_duration_ms: number;
  correlationId: string | null;
}
```

### 9.5 `tts.voice.listed`

```typescript
payload: {
  provider_id: string;
  voices: Array<{ voice_id: string; name: string; language: string }>;
  count: number;
}
```

### 9.6 `tts.health.checked`

```typescript
payload: {
  provider_id: string;
  available: boolean;
  latencyMs: number;
  server_status: string | null;
  error: string | null;
}
```

---

## 10. TtsRequest Validation

Validation runs inside `synthesize()` before any HTTP call is made.

| Field | Rule | Error code |
|-------|------|-----------|
| `text` | Non-empty string | `INVALID_CONFIG` |
| `text` | Length ≤ 10_000 characters | `INVALID_CONFIG` |
| `speed` | If set: number in range [0.5, 2.0] | `INVALID_CONFIG` |
| `output_format` | If set: one of `"wav"`, `"mp3"`, `"ogg"`, `"pcm"` | `INVALID_CONFIG` |
| `voice_id` | If set: non-empty string | `INVALID_CONFIG` |
| `language` | If set: non-empty string | `INVALID_CONFIG` |

---

## 11. Test Specification

### 11.1 File location

```
packages/tts-provider/src/__tests__/supertonic.test.ts
```

### 11.2 Test setup

```typescript
import { vi, describe, it, expect, beforeEach } from "vitest";
import {
  createSupertonicAdapter,
  SUPERTONIC_ADAPTER_DEFAULTS,
} from "../adapters/supertonic.ts";
import type { SupertonicAdapterConfig } from "../adapters/supertonic.ts";
import { TtsProviderError } from "../index.ts";
import type { TtsRequest } from "../index.ts";

const BASE_CONFIG: SupertonicAdapterConfig = {
  provider_id: "supertonic-local",
  base_url: "http://localhost:8880/v1",
  default_voice_id: "supertonic-default",
  default_language: "en-US",
  timeout_ms: 30_000,
  output_dir: "/tmp/tts-output",
  default_output_format: "wav",
  privacy_mode: false,
};

const VOICES_RESPONSE = {
  voices: [
    { voice_id: "supertonic-default", name: "Supertonic Default", language: "en-US", gender: "neutral" },
    { voice_id: "bonsai-voice-1",     name: "Bonsai Voice 1",     language: "en-US", gender: "female" },
  ],
};

const AUDIO_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46]); // "RIFF" WAV header mock

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}): typeof fetch {
  return vi.fn().mockResolvedValue(
    new Response(
      typeof body === "string" || body instanceof Uint8Array
        ? body
        : JSON.stringify(body),
      { status, headers: { "Content-Type": "application/json", ...headers } },
    ),
  );
}

function audioFetch(bytes: Uint8Array, headers: Record<string, string> = {}): typeof fetch {
  return vi.fn().mockResolvedValue(
    new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "X-Synthesis-Id": "synth_test123",
        "X-Audio-Duration-Ms": "1500",
        "X-Characters": "5",
        ...headers,
      },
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

function mockWriter(): AudioWriterFn {
  return vi.fn().mockResolvedValue(undefined);
}

function makeAdapter(
  configOverride: Partial<SupertonicAdapterConfig> = {},
  fetchFn?: typeof fetch,
  writer?: AudioWriterFn,
) {
  return createSupertonicAdapter({
    config: { ...BASE_CONFIG, ...configOverride },
    fetchImpl: fetchFn ?? audioFetch(AUDIO_BYTES),
    audioWriter: writer ?? mockWriter(),
  });
}
```

### 11.3 Config validation tests

**`describe("config validation")`**

| Test | Input | Expected |
|------|-------|----------|
| accepts valid config | `BASE_CONFIG` | no throw |
| rejects empty provider_id | `provider_id: ""` | throws `INVALID_CONFIG` |
| rejects provider_id with whitespace | `provider_id: "a b"` | throws |
| rejects base_url without /v1 | `base_url: "http://localhost:8880"` | throws |
| rejects non-http base_url | `base_url: "ws://localhost/v1"` | throws |
| rejects empty default_voice_id | `default_voice_id: ""` | throws |
| rejects timeout_ms below 1000 | `timeout_ms: 500` | throws |
| rejects timeout_ms above 300000 | `timeout_ms: 400_000` | throws |
| rejects invalid default_output_format | `default_output_format: "flac"` | throws |
| exposes config via getConfig() | valid config | returns config |
| SUPERTONIC_ADAPTER_DEFAULTS has expected values | | base_url, timeout_ms, format |

### 11.4 Health check tests

**`describe("isAvailable")`**

| Test | Mock | Expected |
|------|------|----------|
| returns true when server responds `{ status: "ok" }` | 200 `{ status: "ok" }` | `true` |
| returns false when status is not "ok" | 200 `{ status: "loading" }` | `false` |
| returns false on HTTP 503 | 503 response | `false` |
| returns false on ECONNREFUSED | network error | `false` |
| returns false on timeout | AbortError | `false` |
| never throws on any failure | any error | resolves to `false` |
| probes server root /health not /v1/health | ok response | URL is `http://localhost:8880/health` |
| emits tts.health.checked on live probe | ok + bus | event published |
| caches result within TTL | single ok mock | fetch called once for two isAvailable() calls |

### 11.5 Health state tests

**`describe("getHealth")`**

| Test | Scenario | Expected |
|------|----------|----------|
| returns UNKNOWN before any probe | fresh adapter | `status: "UNKNOWN"` |
| returns HEALTHY after successful isAvailable | ok response | `status: "HEALTHY"` |
| returns UNAVAILABLE after failed probe | network error | `status: "UNAVAILABLE"` |
| is synchronous | — | not a Promise |

### 11.6 Boot tests

**`describe("boot")`**

| Test | Scenario | Expected |
|------|----------|----------|
| resolves when server unreachable | network error | resolves |
| calls /health then /v1/voices on success | ok + voices | fetch called twice |
| caches voices after successful boot | ok + voices | `getVoiceCache()` non-null |
| voice cache is null after failed boot | network error | `getVoiceCache() === null` |
| emits tts.voice.listed on success | ok + voices + bus | event published |
| emits tts.health.checked on failure | network error + bus | event published |
| subsequent boot() is a no-op | already booted | fetch not called again |

### 11.7 Synthesis tests — happy path

**`describe("synthesize — happy path")`**

| Test | Input | Expected |
|------|-------|----------|
| returns TtsSynthesisResult with audio_path | valid request | non-empty `audio_path` |
| audio_path is inside output_dir | valid request | path starts with output_dir |
| uses default_voice_id when voice_id absent | no voice_id | body.voice_id === config.default_voice_id |
| uses request voice_id when set | `voice_id: "bonsai-voice-1"` | body.voice_id === "bonsai-voice-1" |
| uses default_language when language absent | no language | body.language === config.default_language |
| uses default_output_format when format absent | no format | body.output_format === "wav" |
| uses request output_format when set | `output_format: "mp3"` | body.output_format === "mp3" |
| defaults speed to 1.0 | no speed | body.speed === 1.0 |
| passes request speed | `speed: 1.5` | body.speed === 1.5 |
| calls audioWriter with correct path and bytes | valid request | writer called with (path, bytes) |
| synthesis_duration_ms is non-negative | — | ≥ 0 |
| reads synthesis_id from X-Synthesis-Id header | header present | matches header |
| reads audio_duration_ms from header | header present | matches header |
| result.private is false for non-private request | no privacy | `false` |

### 11.8 Synthesis tests — request validation

**`describe("synthesize — request validation")`**

| Test | Input | Expected |
|------|-------|----------|
| throws INVALID_CONFIG for empty text | `text: ""` | throws |
| throws INVALID_CONFIG for text over 10000 chars | 10001-char string | throws |
| throws INVALID_CONFIG for speed below 0.5 | `speed: 0.2` | throws |
| throws INVALID_CONFIG for speed above 2.0 | `speed: 3.0` | throws |
| throws INVALID_CONFIG for invalid output_format | `output_format: "flac"` | throws |

### 11.9 Synthesis tests — error handling

**`describe("synthesize — error handling")`**

| Test | Scenario | Expected |
|------|----------|----------|
| throws PROVIDER_UNAVAILABLE on timeout | AbortError | `TtsProviderError("PROVIDER_UNAVAILABLE")` |
| throws PROVIDER_UNAVAILABLE on ECONNREFUSED | network error | throws |
| throws INVALID_CONFIG on HTTP 400 | 400 response | throws |
| throws VOICE_NOT_FOUND on HTTP 404 | 404 response | `TtsProviderError("VOICE_NOT_FOUND")` |
| throws SYNTHESIS_FAILED on HTTP 500 | 500 response | `TtsProviderError("SYNTHESIS_FAILED")` |
| throws SYNTHESIS_FAILED on empty audio bytes | 200 + empty body | throws |
| throws WRITE_FAILED when audioWriter rejects | writer throws | `TtsProviderError("WRITE_FAILED")` |
| emits tts.synthesis.failed on every error | any throw + bus | event published |

### 11.10 Privacy mode tests

**`describe("privacy mode")`**

| Test | Setup | Expected |
|------|-------|----------|
| text is "[PRIVATE]" in event when request.policy_context.private=true | private request | event payload.text === "[PRIVATE]" |
| uses request_label when provided | `request_label: "agent-narration"` | event payload.text === "agent-narration" |
| global privacy_mode=true makes all requests private | `config.privacy_mode: true` | all event payloads have "[PRIVATE]" |
| synthesis still proceeds when private | private request | returns valid TtsSynthesisResult |
| result.private is true for private request | private request | `result.private === true` |
| text is NOT redacted in event when private=false | non-private request | event payload.text === actual text |
| audio_path is never redacted (not content) | private request | event payload.audio_path present |
| characters field is never redacted (count not content) | private request | event payload.characters is a number |

### 11.11 Event emission tests

**`describe("events")`**

| Test | Expected |
|------|----------|
| emits tts.synthesis.started before HTTP call | event published before fetch resolves |
| emits tts.synthesis.completed on success | event published with audio_path |
| emits tts.synthesis.failed on synthesis error | event published with error_code |
| emits tts.synthesis.failed on write error | writer rejects → failed event |
| correlationId forwarded to started and completed | request.correlationId present in events |
| completed event has synthesis_duration_ms | derived from wall clock |

### 11.12 listVoices tests

**`describe("listVoices")`**

| Test | Expected |
|------|----------|
| returns voice array from server | length matches VOICES_RESPONSE.voices |
| maps voice fields correctly | voice_id, name, language present |
| throws PROVIDER_UNAVAILABLE on network error | throws |
| emits tts.voice.listed on success | event published |

### 11.13 Required test count

Target: **≥ 50 tests**. All pass with `pnpm vitest run packages/tts-provider`.

---

## 12. Implementation Checklist

```
packages/tts-provider/package.json
  [ ] name: "@menog-os/tts-provider"
  [ ] dependencies: @menog-os/shared-types, @menog-os/event-bus
  [ ] type: "module"

packages/tts-provider/tsconfig.json
  [ ] extends ../../tsconfig.base.json
  [ ] references: shared-types, event-bus

packages/tts-provider/src/index.ts
  [ ] TtsProviderStatus type
  [ ] TtsProviderHealth interface
  [ ] TtsOutputFormat type
  [ ] TtsPrivacyContext interface
  [ ] TtsRequest interface
  [ ] TtsVoiceMetadata interface
  [ ] TtsSynthesisResult interface
  [ ] TtsProviderApi interface
  [ ] TtsProviderErrorCode constant + type
  [ ] TtsProviderError class

packages/tts-provider/src/adapters/supertonic.ts
  [ ] SupertonicAdapterConfig interface
  [ ] SUPERTONIC_ADAPTER_DEFAULTS constant
  [ ] AudioWriterFn type
  [ ] SupertonicAdapterOptions interface
  [ ] SupertonicAdapterApi extends TtsProviderApi
  [ ] createSupertonicAdapter() factory
  [ ] validateConfig() — throws INVALID_CONFIG
  [ ] validateRequest() — throws INVALID_CONFIG on bad TtsRequest
  [ ] isPrivate() helper — config.privacy_mode OR request.policy_context.private
  [ ] safeText() helper — returns text or label/[PRIVATE]
  [ ] serverRoot() — strips /v1 from base_url
  [ ] probeHealth() — GET /health, never throws
  [ ] fetchWithTimeout() — AbortController wrapper
  [ ] defaultAudioWriter — Node fs/promises.writeFile
  [ ] boot() — health probe, voice list, cache, events
  [ ] shutdown() — clear state, set UNKNOWN
  [ ] isAvailable() — 10s TTL cache, live probe on miss
  [ ] getHealth() — synchronous
  [ ] getVoiceCache() — returns cached voices or null
  [ ] getConfig() — returns resolved config
  [ ] listVoices() — GET /v1/voices, event
  [ ] synthesize() — validate, emit started, POST, write, emit completed
  [ ] Error mapping: 400→INVALID_CONFIG, 404→VOICE_NOT_FOUND, 5xx→SYNTHESIS_FAILED
  [ ] Privacy mode enforcement in all emitted event payloads

packages/tts-provider/src/__tests__/supertonic.test.ts
  [ ] config validation: 11+ tests
  [ ] isAvailable: 9+ tests
  [ ] getHealth: 4+ tests
  [ ] boot: 7+ tests
  [ ] synthesize happy path: 14+ tests
  [ ] synthesize request validation: 5+ tests
  [ ] synthesize error handling: 8+ tests
  [ ] privacy mode: 8+ tests
  [ ] events: 6+ tests
  [ ] listVoices: 4+ tests
```

---

## 13. Definition of Done

- [ ] `createSupertonicAdapter()` validates config synchronously and throws `INVALID_CONFIG` on failure
- [ ] `boot()` always resolves; health and voice cache set appropriately for available/unavailable server
- [ ] `isAvailable()` never throws; returns `false` on any server problem; uses 10-second TTL cache
- [ ] `synthesize()` sends correct JSON to `POST /v1/synthesize`, receives binary audio bytes, and writes them via `audioWriter`
- [ ] Privacy mode: text never appears in events when `config.privacy_mode === true` or `request.policy_context.private === true`
- [ ] Audio file path is never redacted (it is a file reference, not content)
- [ ] All five `tts.*` event types emitted with correct payloads
- [ ] `tts.synthesis.completed` and `tts.synthesis.failed` events are audited when `AuditLogApi` is wired
- [ ] `audioWriter` is fully injectable — test suite has zero real file-system writes
- [ ] `fetchImpl` is fully injectable — test suite has zero real network calls
- [ ] `pnpm vitest run packages/tts-provider` exits 0 with ≥ 50 tests passing
- [ ] Root `tsconfig.json` references `packages/tts-provider`
- [ ] `vitest.config.ts` resolves `@menog-os/tts-provider` alias
