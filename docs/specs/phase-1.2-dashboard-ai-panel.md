# Spec: Dashboard AI Runtime Panel

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `apps/dashboard`  
**Entry point:** `apps/dashboard/src/views/AiRuntime.tsx`

---

## 1. Responsibility

The AI Runtime Panel is a new **sixth tab** added to the Menog OS dashboard. It gives developers a single read-only view of the entire local AI stack without requiring terminal access.

The panel:

1. Displays the active model provider and its health status
2. Shows a health card for every registered provider (PrismML, Supertonic TTS, WebGPU)
3. Lists all Bonsai models from the registry with their current status
4. Shows Pi Agent bridge session list and session states
5. Displays the WebGPU capability detection result
6. Streams recent AI events and recent TTS events in a tabbed feed
7. Shows policy decisions scoped to AI capability calls
8. Never displays raw prompt or response text — metadata only, always

The panel does **not**:

- Allow any mutations (no register, no delete, no state change buttons)
- Auto-poll (data loads once on tab mount; a refresh button reloads all sections)
- Render audio waveforms, model weights, or binary data
- Show GPU adapter raw limits or low-level device capabilities (summary only)
- Expose agent IDs or session IDs as links (read-only labels)

---

## 2. Navigation Change

`src/App.tsx` gains one additional tab entry. The tab order becomes:

```
Overview | Agents | Events | Policy | Audit | AI Runtime
```

The new tab label is **"AI Runtime"** and maps to `view === "ai-runtime"`.

---

## 3. New API Endpoints

The runtime daemon must expose five new routes under `/ai/`. These are consumed exclusively by the dashboard API layer.

| Method | Path | Returns |
|--------|------|---------|
| `GET` | `/ai/status` | `AiRuntimeStatus` |
| `GET` | `/ai/models` | `BonsaiModelEntry[]` |
| `GET` | `/ai/sessions` | `PiSession[]` |
| `GET` | `/ai/events` | `AiEvent[]` (type prefix `ai.`) |
| `GET` | `/ai/tts/events` | `AiEvent[]` (type prefix `tts.`) |
| `GET` | `/ai/policy/decisions` | `AiPolicyDecision[]` |

All endpoints return JSON. All return the most recent records, newest first. No pagination in Phase 1.2 (capped at 50 entries per response).

---

## 4. New Types in `api.ts`

Add to `apps/dashboard/src/api.ts` after the existing type block:

```typescript
// ── AI Runtime types ──────────────────────────────────────────────────────────

export type AiProviderStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export type AiProviderKind = "llm" | "tts" | "stt" | "embedding" | "vision";

export interface AiProviderHealth {
  /** Stable provider identifier (e.g. "prismml-bonsai", "supertonic"). */
  name: string;
  displayName: string;
  kind: AiProviderKind;
  priority: number;
  status: AiProviderStatus;
  latencyMs: number | null;
  /**
   * True when this provider is a Phase 2 placeholder and is always excluded
   * from routing. Shown with a "Phase 2" badge rather than a health badge.
   */
  isPlaceholder: boolean;
  checkedAt: number | null;
  error: string | null;
}

export interface GpuCapabilityStatus {
  /** True only when a fully functional WebGPU adapter was confirmed. */
  supported: boolean;
  /** Short human-readable reason when supported === false. */
  reason: string;
  /** Adapter description string from the GPU, or null if not detected. */
  adapterName: string | null;
  estimatedVramBytes: number | null;
  detectedAt: number | null;
}

export interface AiRuntimeStatus {
  /**
   * The provider currently selected for LLM calls by the router
   * (lowest-priority available, non-placeholder). Null when no provider is up.
   */
  activeProvider: AiProviderHealth | null;
  /** All registered providers, including unavailable and placeholder ones. */
  providers: AiProviderHealth[];
  gpu: GpuCapabilityStatus;
}

export interface BonsaiModelEntry {
  model_id: string;
  name: string;
  size_class: "1.7B" | "4B" | "8B";
  format: "gguf" | "mlx-1bit";
  backend: "llama.cpp" | "prismml" | "mlx";
  status: "REGISTERED" | "AVAILABLE" | "MISSING" | "LOADING" | "ACTIVE" | "ERROR";
  path_or_endpoint: string;
  memory_estimate_mb: number;
  context_limit: number;
  error_reason: string | null;
}

export interface PiSession {
  sessionId: string;
  providerName: string;
  status: "IDLE" | "ACTIVE" | "TERMINATED" | "ERROR";
  createdAt: number;
  lastActivityAt: number | null;
  errorReason: string | null;
}

export interface AiEvent {
  id: string;
  type: string;
  source: string;
  timestamp: number;
  /** Metadata-only payload — prompt/response text is never included. */
  payload: Record<string, unknown>;
}

export interface AiPolicyDecision {
  id: string;
  agentId: string;
  modelProvider: string;
  taskType: string;
  capability: string;
  verdict: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";
  riskLevel: string;
  reason: string;
  timestamp: number;
  /** True when the original prompt was redacted server-side. */
  redacted: boolean;
}
```

---

## 5. New API Functions in `api.ts`

Add after the existing API functions:

```typescript
// ── AI Runtime API ────────────────────────────────────────────────────────────

export async function fetchAiStatus(): Promise<AiRuntimeStatus> {
  return request<AiRuntimeStatus>("/ai/status");
}

export async function fetchAiModels(): Promise<BonsaiModelEntry[]> {
  return request<BonsaiModelEntry[]>("/ai/models");
}

export async function fetchAiSessions(): Promise<PiSession[]> {
  return request<PiSession[]>("/ai/sessions");
}

export async function fetchAiEvents(): Promise<AiEvent[]> {
  return request<AiEvent[]>("/ai/events");
}

export async function fetchAiTtsEvents(): Promise<AiEvent[]> {
  return request<AiEvent[]>("/ai/tts/events");
}

export async function fetchAiPolicyDecisions(): Promise<AiPolicyDecision[]> {
  return request<AiPolicyDecision[]>("/ai/policy/decisions");
}
```

---

## 6. Component: `AiRuntime.tsx`

### 6.1 File location

```
apps/dashboard/src/views/AiRuntime.tsx
```

### 6.2 Sections

The view renders six sections stacked vertically, each independently handling its own loading/error state. A single **"Refresh"** button at the top reloads all six sections simultaneously.

```
┌─────────────────────────────────────────────────────────────┐
│  AI Runtime                                    [Refresh]    │
├─────────────────────────────────────────────────────────────┤
│  Active Provider                                            │
│  ┌────────────────────────────────────────────────────────┐ │
│  │  • PrismML Bonsai  ·  LLM  ·  HEALTHY  ·  42 ms      │ │
│  └────────────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────────────┤
│  Provider Health                                            │
│  ┌────────────┐  ┌─────────────┐  ┌───────────────────┐   │
│  │ PrismML    │  │ Supertonic  │  │ WebGPU  [Phase 2]  │   │
│  │ HEALTHY    │  │ UNAVAILABLE │  │ ─────────────────  │   │
│  └────────────┘  └─────────────┘  └───────────────────┘   │
├─────────────────────────────────────────────────────────────┤
│  Bonsai Models  (6 registered)                             │
│  ┌────────────────────────────────────────────────────────┐ │
│  │ ID · Name · Size · Format · Backend · Status · Memory │ │
│  │ …                                                      │ │
│  └────────────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────────────┤
│  Pi Agent Sessions  (2 sessions)                           │
│  ┌────────────────────────────────────────────────────────┐ │
│  │ ID · Provider · Status · Created · Last Activity      │ │
│  │ …                                                      │ │
│  └────────────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────────────┤
│  Recent Events        [AI Events]  [TTS Events]            │
│  ┌────────────────────────────────────────────────────────┐ │
│  │ timestamp · type · source · payload keys              │ │
│  │ …  (metadata only, no prompt text)                    │ │
│  └────────────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────────────┤
│  AI Policy Decisions                                        │
│  ┌────────────────────────────────────────────────────────┐ │
│  │ verdict · agent · provider · capability · timestamp   │ │
│  │ …                                                      │ │
│  └────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────┘
```

### 6.3 Component state

```typescript
// All loaded in parallel on mount and on Refresh click.
const [status, setStatus] = useState<AiRuntimeStatus | null>(null);
const [models, setModels] = useState<BonsaiModelEntry[]>([]);
const [sessions, setSessions] = useState<PiSession[]>([]);
const [aiEvents, setAiEvents] = useState<AiEvent[]>([]);
const [ttsEvents, setTtsEvents] = useState<AiEvent[]>([]);
const [decisions, setDecisions] = useState<AiPolicyDecision[]>([]);
const [loading, setLoading] = useState(true);
const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
const [eventTab, setEventTab] = useState<"ai" | "tts">("ai");
```

### 6.4 Data loading

```typescript
function loadAll(): void {
  setLoading(true);
  setErrors({});

  Promise.allSettled([
    fetchAiStatus().then(setStatus),
    fetchAiModels().then(setModels),
    fetchAiSessions().then(setSessions),
    fetchAiEvents().then(setAiEvents),
    fetchAiTtsEvents().then(setTtsEvents),
    fetchAiPolicyDecisions().then(setDecisions),
  ]).then((results) => {
    const keys = ["status", "models", "sessions", "aiEvents", "ttsEvents", "decisions"];
    const newErrors: Record<string, string> = {};
    results.forEach((r, i) => {
      if (r.status === "rejected") newErrors[keys[i]] = String(r.reason);
    });
    setErrors(newErrors);
    setLoading(false);
  });
}

useEffect(() => { loadAll(); }, []);
```

Individual section errors are displayed inline — one section failing does not prevent others from rendering.

### 6.5 Section: Active Provider Banner

- Render only when `status?.activeProvider` is non-null
- Shows: `displayName`, `kind` badge, `status` badge, `latencyMs` (or "–" if null)
- Background color: green-tinted when `HEALTHY`, amber when `DEGRADED`, red when `UNAVAILABLE`
- When `status !== null && status.activeProvider === null`: render "No provider available" warning banner in red

### 6.6 Section: Provider Health Grid

- One card per `status.providers` entry
- Card displays: `displayName`, `kind`, health badge OR "Phase 2" label if `isPlaceholder`
- Health badge colors:
  - `HEALTHY` → green (`#22c55e`)
  - `DEGRADED` → amber (`#f59e0b`)
  - `UNAVAILABLE` → red (`#ef4444`)
  - `UNKNOWN` → gray (`#6b7280`)
- Cards are arranged in a CSS grid (3 columns on wide screens)
- Unavailable providers render their card with reduced opacity (0.6) and a "!" prefix on the badge

### 6.7 Section: Bonsai Model Registry Table

Columns: **Model ID** | **Name** | **Size** | **Format** | **Backend** | **Status** | **Memory**

- Status badge colors:
  - `AVAILABLE` → green
  - `ACTIVE` → indigo
  - `LOADING` → amber
  - `REGISTERED` → gray
  - `MISSING` → red
  - `ERROR` → red with error_reason in title tooltip
- Memory: display as `{N} MB`
- `path_or_endpoint` is NOT shown (may contain local filesystem paths)
- When `models` is empty: render "No models registered" in gray italic
- Table header row sticky

### 6.8 Section: Pi Agent Sessions

Columns: **Session ID** | **Provider** | **Status** | **Created** | **Last Activity**

- Status badge colors match session status: `ACTIVE` → green, `IDLE` → gray, `TERMINATED` → gray/dim, `ERROR` → red
- Timestamps: formatted as `HH:MM:SS` (local time)
- When `sessions` is empty: render "No active sessions"

### 6.9 Section: Recent Events Feed (tabbed)

Two sub-tabs: **AI Events** | **TTS Events**

Each feed shows up to 20 events, newest first.

**Per event row:**
- Timestamp (`HH:MM:SS.mmm`)
- Event type (full string, e.g. `ai.policy.denied`)
- Source
- Payload summary: shows the payload's **top-level key names only** — never values

**Privacy rule (hard):** The payload column shows only key names, formatted as `{ key1, key2, key3 }`. No values are rendered. This prevents any prompt text from leaking into the UI even if the daemon accidentally included it in an event payload.

Example:
```
14:23:01.441  ai.policy.evaluated  policy-bridge  { agentId, modelProvider, taskType, verdict, riskLevel }
```

- When `aiEvents` or `ttsEvents` is empty for the active tab: render "No events recorded"

### 6.10 Section: AI Policy Decisions

Columns: **Verdict** | **Agent** | **Provider** | **Capability** | **Task** | **Time** | **Redacted**

- Verdict badge: `ALLOW` → green, `DENY` → red, `REQUIRE_USER_APPROVAL` → amber
- `redacted` column: checkmark (✓) when `true`, dash (–) when `false`
- `reason` shown in a title tooltip on the row (hover to reveal)
- Timestamps: `HH:MM:SS` local time
- When empty: "No AI policy decisions recorded"

---

## 7. Privacy Guarantees

The following rules are **invariants**, not preferences:

1. **No prompt text.** No component in `AiRuntime.tsx` renders `completionRequest.messages`, `prompt`, `text`, `content`, or any field whose key contains the substring `"prompt"`, `"content"`, or `"text"` from any event payload.

2. **Payload keys only.** The events feed section renders `Object.keys(event.payload).join(", ")` wrapped in `{ }` — never `JSON.stringify(event.payload)`.

3. **Server-side redaction trust.** When `AiPolicyDecision.redacted === true`, the reason column shows the text as-is (the server has already redacted the prompt from the reason string). The dashboard does not add additional redaction logic.

4. **No inference.** The dashboard does not attempt to deduce prompt content from token counts, timing, or any other metadata.

---

## 8. Styling Conventions

All styling follows the existing dashboard conventions (inline CSS objects, dark theme). Key additions:

```typescript
// Status badge base style
const badge = (color: string): React.CSSProperties => ({
  display: "inline-block",
  padding: "2px 8px",
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 600,
  backgroundColor: color,
  color: "#fff",
});

// Provider card style
const providerCard: React.CSSProperties = {
  background: "#1e2130",
  border: "1px solid #2a2d3e",
  borderRadius: 8,
  padding: "12px 16px",
  minWidth: 160,
};

// Unavailable card overlay
const unavailableCard: React.CSSProperties = {
  ...providerCard,
  opacity: 0.6,
};

// Section header
const sectionHeader: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "#94a3b8",
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  marginBottom: 8,
};
```

Status colors:
- Green: `#22c55e` (HEALTHY, ALLOW, AVAILABLE, ACTIVE session)
- Amber: `#f59e0b` (DEGRADED, REQUIRE_USER_APPROVAL, LOADING)
- Red: `#ef4444` (UNAVAILABLE, DENY, MISSING, ERROR)
- Indigo: `#818cf8` (ACTIVE model)
- Gray: `#6b7280` (UNKNOWN, REGISTERED, IDLE, TERMINATED, Phase 2)

---

## 9. Test Specification

### 9.1 File location

```
apps/dashboard/src/__tests__/ai-runtime.test.tsx
```

### 9.2 Test setup

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import App from "../App";
import * as api from "../api";

vi.mock("../api");

const MOCK_STATUS: AiRuntimeStatus = {
  activeProvider: {
    name: "prismml-bonsai",
    displayName: "PrismML Bonsai",
    kind: "llm",
    priority: 1,
    status: "HEALTHY",
    latencyMs: 42,
    isPlaceholder: false,
    checkedAt: Date.now(),
    error: null,
  },
  providers: [
    {
      name: "prismml-bonsai",
      displayName: "PrismML Bonsai",
      kind: "llm",
      priority: 1,
      status: "HEALTHY",
      latencyMs: 42,
      isPlaceholder: false,
      checkedAt: Date.now(),
      error: null,
    },
    {
      name: "supertonic",
      displayName: "Supertonic TTS",
      kind: "tts",
      priority: 2,
      status: "UNAVAILABLE",
      latencyMs: null,
      isPlaceholder: false,
      checkedAt: Date.now(),
      error: "connection refused",
    },
    {
      name: "webgpu",
      displayName: "WebGPU Inference",
      kind: "llm",
      priority: 99,
      status: "UNKNOWN",
      latencyMs: null,
      isPlaceholder: true,
      checkedAt: null,
      error: null,
    },
  ],
  gpu: {
    supported: false,
    reason: "webgpu_not_available",
    adapterName: null,
    estimatedVramBytes: null,
    detectedAt: Date.now(),
  },
};

const MOCK_MODELS: BonsaiModelEntry[] = [
  {
    model_id: "bonsai-4b-gguf",
    name: "Bonsai 4B GGUF",
    size_class: "4B",
    format: "gguf",
    backend: "llama.cpp",
    status: "AVAILABLE",
    path_or_endpoint: "/models/bonsai-4b.gguf",
    memory_estimate_mb: 2400,
    context_limit: 8192,
    error_reason: null,
  },
  {
    model_id: "bonsai-1.7b-mlx-1bit",
    name: "Bonsai 1.7B MLX 1-bit",
    size_class: "1.7B",
    format: "mlx-1bit",
    backend: "mlx",
    status: "MISSING",
    path_or_endpoint: "/models/bonsai-1.7b-mlx",
    memory_estimate_mb: 300,
    context_limit: 4096,
    error_reason: null,
  },
];

const MOCK_SESSIONS: PiSession[] = [
  {
    sessionId: "sess-1",
    providerName: "prismml-bonsai",
    status: "ACTIVE",
    createdAt: Date.now() - 5000,
    lastActivityAt: Date.now() - 100,
    errorReason: null,
  },
];

const MOCK_AI_EVENTS: AiEvent[] = [
  {
    id: "evt-1",
    type: "ai.policy.evaluated",
    source: "policy-bridge",
    timestamp: Date.now(),
    payload: { agentId: "agent-1", verdict: "ALLOW", capability: "ai.llm.complete" },
  },
];

const MOCK_TTS_EVENTS: AiEvent[] = [
  {
    id: "evt-2",
    type: "tts.synthesis.completed",
    source: "supertonic",
    timestamp: Date.now(),
    payload: { voice_id: "af_sky", characters: 120, durationMs: 1400 },
  },
];

const MOCK_DECISIONS: AiPolicyDecision[] = [
  {
    id: "dec-1",
    agentId: "agent-1",
    modelProvider: "prismml-bonsai",
    taskType: "short_chat",
    capability: "ai.llm.complete",
    verdict: "ALLOW",
    riskLevel: "LOW",
    reason: "capability is explicitly allowed",
    timestamp: Date.now(),
    redacted: false,
  },
  {
    id: "dec-2",
    agentId: "agent-2",
    modelProvider: "openai-api",
    taskType: "coding",
    capability: "ai.llm.complete",
    verdict: "DENY",
    riskLevel: "HIGH",
    reason: "PROVIDER_NOT_LOCAL: provider is not a local provider",
    timestamp: Date.now(),
    redacted: true,
  },
];

function setupMocks(): void {
  vi.mocked(api.fetchAiStatus).mockResolvedValue(MOCK_STATUS);
  vi.mocked(api.fetchAiModels).mockResolvedValue(MOCK_MODELS);
  vi.mocked(api.fetchAiSessions).mockResolvedValue(MOCK_SESSIONS);
  vi.mocked(api.fetchAiEvents).mockResolvedValue(MOCK_AI_EVENTS);
  vi.mocked(api.fetchAiTtsEvents).mockResolvedValue(MOCK_TTS_EVENTS);
  vi.mocked(api.fetchAiPolicyDecisions).mockResolvedValue(MOCK_DECISIONS);
}

async function openAiTab(): Promise<void> {
  render(<App />);
  fireEvent.click(screen.getByText("AI Runtime"));
  await waitFor(() => expect(api.fetchAiStatus).toHaveBeenCalled());
}
```

### 9.3 Navigation tests

**`describe("navigation")`**

| Test | Expected |
|------|----------|
| renders "AI Runtime" tab in nav | `screen.getByText("AI Runtime")` exists |
| clicking tab switches view | AI Runtime content visible |
| other tabs remain accessible | clicking Overview renders Overview content |
| AI Runtime tab has aria-current when active | `aria-current="page"` on tab |

### 9.4 Provider health tests

**`describe("provider health")`**

| Test | Expected |
|------|----------|
| shows active provider banner | "PrismML Bonsai" text visible |
| shows HEALTHY badge for active provider | "HEALTHY" text visible |
| shows latency in active banner | "42" or "42 ms" visible |
| shows three provider cards | all three displayNames visible |
| UNAVAILABLE provider card renders UNAVAILABLE badge | "UNAVAILABLE" visible |
| Phase 2 placeholder shows "Phase 2" label instead of health badge | "Phase 2" visible, no "UNKNOWN" badge |
| no active provider shows warning | status.activeProvider=null → warning banner visible |
| error loading status shows error message | fetchAiStatus rejects → error text in status section |

### 9.5 Bonsai model table tests

**`describe("Bonsai model table")`**

| Test | Expected |
|------|----------|
| renders model table with correct columns | column headers visible |
| shows bonsai-4b-gguf entry | "Bonsai 4B GGUF" visible |
| shows AVAILABLE status badge | "AVAILABLE" visible |
| shows MISSING status badge | "MISSING" visible |
| does NOT show path_or_endpoint | `/models/bonsai-4b.gguf` NOT in document |
| shows memory in MB | "2400 MB" or "2 400 MB" visible |
| empty models shows empty message | fetchAiModels returns [] → "No models registered" |
| error loading models shows section error | fetchAiModels rejects → error in models section |

### 9.6 Pi session tests

**`describe("Pi sessions")`**

| Test | Expected |
|------|----------|
| renders sessions section | "Pi Agent Sessions" heading visible |
| shows session with ACTIVE badge | "ACTIVE" badge in sessions section |
| shows provider name for session | "prismml-bonsai" visible |
| empty sessions shows empty message | fetchAiSessions returns [] → "No active sessions" |
| error loading sessions shows section error | fetchAiSessions rejects → error in sessions section |

### 9.7 GPU status tests

**`describe("GPU status")`**

| Test | Expected |
|------|----------|
| renders GPU section | "WebGPU" label visible in provider grid |
| shows "Phase 2" for placeholder provider | WebGPU card has "Phase 2" not health badge |
| supported=false renders not-supported indicator | "webgpu_not_available" or "Not supported" visible |

### 9.8 Events feed tests

**`describe("recent events feed")`**

| Test | Expected |
|------|----------|
| renders AI Events tab by default | "AI Events" tab is active |
| shows AI event type string | "ai.policy.evaluated" visible |
| shows event source | "policy-bridge" visible |
| shows payload keys NOT values | `{ agentId, verdict, capability }` visible; "agent-1" NOT visible |
| clicking TTS Events tab switches feed | "tts.synthesis.completed" visible |
| TTS tab shows TTS event payload keys | `{ voice_id, characters, durationMs }` visible |
| TTS tab does NOT show AI event | "ai.policy.evaluated" NOT visible after tab switch |
| empty AI events shows empty message | fetchAiEvents returns [] → "No events recorded" |

### 9.9 Policy decisions tests

**`describe("AI policy decisions")`**

| Test | Expected |
|------|----------|
| renders policy decisions section | "AI Policy Decisions" heading visible |
| shows ALLOW badge in green | "ALLOW" visible |
| shows DENY badge in red | "DENY" visible |
| shows redacted indicator for redacted decisions | checkmark or "✓" for dec-2 |
| shows not-redacted indicator for non-redacted | dash or "–" for dec-1 |
| shows agent and provider columns | "agent-1", "prismml-bonsai" visible |
| shows capability column | "ai.llm.complete" visible |
| empty decisions shows empty message | fetchAiPolicyDecisions returns [] → "No AI policy decisions" |

### 9.10 Privacy invariant tests

**`describe("privacy invariants")`**

| Test | Input | Expected |
|------|-------|----------|
| payload values not rendered in events | payload has `agentId: "agent-1"` | "agent-1" NOT in events feed |
| payload keys ARE rendered | payload has `agentId` key | "agentId" IS in events feed |
| no prompt field rendered | event with key `prompt` | "prompt" key shown, value never shown |
| raw content field not rendered | event with key `content: "hello"` | "hello" NOT in document from events |

### 9.11 Refresh tests

**`describe("refresh")`**

| Test | Expected |
|------|----------|
| Refresh button is present | "Refresh" button visible |
| clicking Refresh calls all six fetch functions again | all 6 mock functions called twice total |

### 9.12 Required test count

Target: **≥ 45 tests** in `ai-runtime.test.tsx`. All pass with `pnpm vitest run apps/dashboard`.

---

## 10. Implementation Checklist

```
apps/dashboard/src/App.tsx
  [ ] Add "AI Runtime" tab (label + view === "ai-runtime" case)
  [ ] Import AiRuntime view

apps/dashboard/src/api.ts
  [ ] AiProviderStatus type
  [ ] AiProviderKind type
  [ ] AiProviderHealth interface
  [ ] GpuCapabilityStatus interface
  [ ] AiRuntimeStatus interface
  [ ] BonsaiModelEntry interface
  [ ] PiSession interface
  [ ] AiEvent interface
  [ ] AiPolicyDecision interface
  [ ] fetchAiStatus()
  [ ] fetchAiModels()
  [ ] fetchAiSessions()
  [ ] fetchAiEvents()
  [ ] fetchAiTtsEvents()
  [ ] fetchAiPolicyDecisions()

apps/dashboard/src/views/AiRuntime.tsx
  [ ] State declarations (status, models, sessions, aiEvents, ttsEvents, decisions, loading, errors, eventTab)
  [ ] loadAll() using Promise.allSettled
  [ ] useEffect calling loadAll() on mount
  [ ] Refresh button wired to loadAll()
  [ ] ActiveProviderBanner section
  [ ] ProviderHealthGrid section (3 cards min)
  [ ] Phase 2 badge for isPlaceholder providers
  [ ] UNAVAILABLE card at reduced opacity
  [ ] BonsaiModelTable section (6 columns — no path)
  [ ] Status badges for all 6 BonsaiModelStatus values
  [ ] PiSessionsSection (session table)
  [ ] EventsFeed section with AI/TTS tabs
  [ ] Payload rendered as key-list only — NEVER values
  [ ] AiPolicyDecisions section (redacted indicator column)
  [ ] Per-section error rendering (other sections unaffected)
  [ ] Empty-state messages for each section
  [ ] Consistent dark-theme inline CSS

apps/dashboard/src/__tests__/ai-runtime.test.tsx
  [ ] navigation: 4+ tests
  [ ] provider health: 8+ tests
  [ ] bonsai model table: 8+ tests
  [ ] Pi sessions: 5+ tests
  [ ] GPU status: 3+ tests
  [ ] events feed: 8+ tests
  [ ] policy decisions: 8+ tests
  [ ] privacy invariants: 4+ tests
  [ ] refresh: 2+ tests
```

---

## 11. Definition of Done

- [ ] "AI Runtime" tab appears in the dashboard navigation bar
- [ ] Active provider banner renders green for HEALTHY, red when no provider is active
- [ ] UNAVAILABLE providers render at reduced opacity with a clearly styled badge
- [ ] WebGPU / placeholder providers show "Phase 2" instead of a health badge
- [ ] Bonsai model table shows all registered models with status badges; path is never shown
- [ ] Events feed renders payload key names only — no payload values ever appear in the DOM
- [ ] Clicking "TTS Events" tab switches the feed to TTS events; AI events are hidden
- [ ] AI policy decisions table shows verdict, redacted flag, agent, provider, capability
- [ ] Each section renders its own error message independently when its API call fails
- [ ] A single Refresh button reloads all six data sources
- [ ] `pnpm vitest run apps/dashboard` exits 0 with ≥ 45 tests passing (existing + new)
- [ ] `pnpm build` exits 0 with no TypeScript errors
