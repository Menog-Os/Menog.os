# Spec: Bonsai Model Registry

**Status:** Draft  
**Phase:** 1.2  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `packages/model-registry`  
**Entry point:** `packages/model-registry/src/index.ts`

---

## 1. Responsibility

The Bonsai Model Registry is a **local, in-memory catalogue** of Bonsai AI models available on the developer's machine. It tracks which models are registered, what format and backend they use, where their files live, whether the files are actually present, and what capabilities each model exposes.

The registry:

1. Holds a typed record for each model with all fields needed to boot a provider adapter
2. Validates records at registration time — missing fields are rejected with a typed error
3. Distinguishes GGUF models (served by llama.cpp / PrismML) from MLX 1-bit models (served by Apple MLX)
4. Checks path availability via a file-system probe — file for GGUF, directory for MLX
5. Emits `model.registry.*` events on registration, status changes, and availability probes
6. Ships a pre-defined catalogue (`BONSAI_CATALOGUE`) with entries for all six supported models
7. Accepts an injectable `checkFs` function so tests never touch the real file system

The registry does **not**:

- Download, quantize, or install model files
- Start or stop the inference server
- Load models into memory
- Persist registry state between process restarts (Phase 1.2 is in-memory only)
- Validate that the model file is a valid GGUF or MLX checkpoint — only path existence is checked

---

## 2. Supported Models

| Model ID | Name | Size | Format | Backend | Memory estimate |
|----------|------|------|--------|---------|-----------------|
| `bonsai-8b-gguf` | Bonsai 8B GGUF | 8B | gguf | llama.cpp | 4 800 MB |
| `bonsai-4b-gguf` | Bonsai 4B GGUF | 4B | gguf | llama.cpp | 2 400 MB |
| `bonsai-1.7b-gguf` | Bonsai 1.7B GGUF | 1.7B | gguf | llama.cpp | 1 100 MB |
| `bonsai-8b-mlx-1bit` | Bonsai 8B MLX 1-bit | 8B | mlx-1bit | mlx | 1 100 MB |
| `bonsai-4b-mlx-1bit` | Bonsai 4B MLX 1-bit | 4B | mlx-1bit | mlx | 600 MB |
| `bonsai-1.7b-mlx-1bit` | Bonsai 1.7B MLX 1-bit | 1.7B | mlx-1bit | mlx | 300 MB |

Memory estimates are approximations for Q4_K_M GGUF and 1-bit MLX quantisation respectively. Actual resident memory will vary by system.

---

## 3. Types

### 3.1 Union types

```typescript
// packages/model-registry/src/index.ts

/** Bonsai parameter-count classes. */
export type BonsaiSizeClass = "1.7B" | "4B" | "8B";

/**
 * File format / quantisation scheme.
 * "gguf"     → served by llama.cpp or PrismML
 * "mlx-1bit" → served by Apple MLX on Apple Silicon
 */
export type BonsaiModelFormat = "gguf" | "mlx-1bit";

/**
 * Inference backend that loads this model.
 * "llama.cpp" → vanilla llama.cpp server
 * "prismml"   → PrismML-managed llama.cpp
 * "mlx"       → Apple MLX runtime
 */
export type BonsaiModelBackend = "llama.cpp" | "prismml" | "mlx";

/**
 * Lifecycle status of a registered model.
 *
 * REGISTERED  → stored in registry; path not yet probed
 * AVAILABLE   → path/directory confirmed present on disk
 * MISSING     → registered but path not found on disk
 * LOADING     → inference server is loading the model
 * ACTIVE      → model is currently loaded and serving requests
 * ERROR       → loading or validation failed
 */
export type BonsaiModelStatus =
  | "REGISTERED"
  | "AVAILABLE"
  | "MISSING"
  | "LOADING"
  | "ACTIVE"
  | "ERROR";
```

### 3.2 Sub-object types

```typescript
/** What the model can do. All fields default to false for unknown models. */
export interface BonsaiModelCapabilities {
  readonly completion: boolean;    // free-form text generation
  readonly chat: boolean;          // multi-turn conversation
  readonly code: boolean;          // code generation / completion
  readonly reasoning: boolean;     // chain-of-thought / structured reasoning
  readonly multilingual: boolean;  // non-English proficiency
}

/** Licensing information for display and compliance checks. */
export interface BonsaiLicenseMetadata {
  readonly license: string;         // SPDX expression, e.g. "Apache-2.0"
  readonly source_url: string;      // canonical model page URL
  readonly commercial_use: boolean; // whether commercial use is permitted
}
```

### 3.3 Core record

```typescript
/**
 * Immutable fields are set at registration and never changed.
 * Mutable fields (status, updated_at, error_reason) are updated
 * via setStatus() or update().
 */
export interface BonsaiModelRecord {
  // ── immutable ─────────────────────────────────────────────
  readonly model_id: string;
  readonly name: string;
  readonly size_class: BonsaiSizeClass;
  readonly format: BonsaiModelFormat;
  readonly backend: BonsaiModelBackend;
  readonly capabilities: BonsaiModelCapabilities;
  readonly license_metadata: BonsaiLicenseMetadata;
  readonly registered_at: number;         // Unix ms

  // ── mutable ───────────────────────────────────────────────
  path_or_endpoint: string;               // file path or endpoint URL; can be updated
  memory_estimate_mb: number;             // RAM/VRAM estimate in MB
  context_limit: number;                  // max context tokens
  status: BonsaiModelStatus;
  updated_at: number;                     // Unix ms; updated on every mutation
  error_reason: string | null;            // set on ERROR status, null otherwise
}
```

### 3.4 Input and patch types

```typescript
/**
 * Input for register(). All fields required except status (defaults to REGISTERED).
 * registered_at and updated_at are set by the registry; do not pass them.
 */
export type BonsaiModelInput = Omit<BonsaiModelRecord, "registered_at" | "updated_at"> & {
  status?: BonsaiModelStatus;
  error_reason?: string | null;
};

/**
 * Partial update passed to update(). Only the listed fields may be changed
 * after registration. Structural fields (model_id, name, format, etc.) are fixed.
 */
export interface BonsaiModelPatch {
  path_or_endpoint?: string;
  memory_estimate_mb?: number;
  context_limit?: number;
  status?: BonsaiModelStatus;
  error_reason?: string | null;
}

/** Filter passed to list() and count(). All fields are optional and AND-combined. */
export interface BonsaiModelFilter {
  size_class?: BonsaiSizeClass | BonsaiSizeClass[];
  format?: BonsaiModelFormat | BonsaiModelFormat[];
  backend?: BonsaiModelBackend | BonsaiModelBackend[];
  status?: BonsaiModelStatus | BonsaiModelStatus[];
  /** Return only models where capabilities[key] === true. */
  has_capability?: keyof BonsaiModelCapabilities;
}
```

### 3.5 Error type

```typescript
export const BonsaiRegistryErrorCode = {
  MODEL_NOT_FOUND: "MODEL_NOT_FOUND",         // get/update/setStatus on unknown model_id
  MODEL_ALREADY_EXISTS: "MODEL_ALREADY_EXISTS", // register() with duplicate model_id
  INVALID_INPUT: "INVALID_INPUT",              // validation failure at register() or update()
} as const;

export type BonsaiRegistryErrorCode =
  (typeof BonsaiRegistryErrorCode)[keyof typeof BonsaiRegistryErrorCode];

export class BonsaiRegistryError extends Error {
  readonly code: BonsaiRegistryErrorCode;
  readonly model_id: string | undefined;

  constructor(code: BonsaiRegistryErrorCode, message: string, model_id?: string) {
    super(message);
    this.name = "BonsaiRegistryError";
    this.code = code;
    this.model_id = model_id;
  }
}
```

---

## 4. Registry API

```typescript
export interface BonsaiModelRegistryApi {
  /**
   * Register a new model record. Throws MODEL_ALREADY_EXISTS if model_id is taken.
   * Throws INVALID_INPUT if any field fails validation (§5).
   * Emits model.registry.registered.
   */
  register(input: BonsaiModelInput): BonsaiModelRecord;

  /**
   * Apply a partial update to a registered model.
   * Throws MODEL_NOT_FOUND if model_id is unknown.
   * Throws INVALID_INPUT if the patch values fail validation.
   * Emits model.registry.updated.
   */
  update(model_id: string, patch: BonsaiModelPatch): BonsaiModelRecord;

  /**
   * Return the record for model_id, or null if not registered.
   * Synchronous — never throws.
   */
  get(model_id: string): BonsaiModelRecord | null;

  /**
   * Return the record for model_id.
   * Throws MODEL_NOT_FOUND if not registered.
   */
  getOrThrow(model_id: string): BonsaiModelRecord;

  /**
   * Return all records matching the optional filter.
   * Returns all records when filter is omitted.
   * Returned array is a snapshot — mutations to it do not affect the registry.
   */
  list(filter?: BonsaiModelFilter): readonly BonsaiModelRecord[];

  /**
   * Count records matching the optional filter.
   * Equivalent to list(filter).length but does not allocate a copy.
   */
  count(filter?: BonsaiModelFilter): number;

  /**
   * Update status (and optionally error_reason) for a registered model.
   * Throws MODEL_NOT_FOUND if model_id is unknown.
   * Emits model.registry.status.changed when the status actually changes.
   * Returns the updated record.
   */
  setStatus(model_id: string, status: BonsaiModelStatus, errorReason?: string): BonsaiModelRecord;

  /**
   * Probe whether the model's path_or_endpoint exists on the file system.
   * For "gguf" format: checks if the file at path_or_endpoint is accessible.
   * For "mlx-1bit" format: checks if the directory at path_or_endpoint is accessible.
   * Updates the model's status to AVAILABLE or MISSING based on the result.
   * Emits model.registry.availability.checked.
   * Never throws — returns MISSING on any I/O error.
   * Throws MODEL_NOT_FOUND if the model_id is not registered.
   */
  checkAvailability(model_id: string): Promise<BonsaiModelStatus>;

  /**
   * Run checkAvailability() for every registered model concurrently.
   * Returns a Map<model_id, BonsaiModelStatus> with the result for each model.
   * Never throws — individual probe failures are captured in the map as MISSING.
   */
  checkAllAvailability(): Promise<Map<string, BonsaiModelStatus>>;

  /**
   * Remove a model from the registry.
   * Returns true if removed, false if model_id was not registered.
   * Emits model.registry.removed.
   */
  remove(model_id: string): boolean;

  /**
   * Remove all models from the registry. Emits no events.
   */
  clear(): void;
}
```

---

## 5. Validation Rules

All validation runs at registration time inside `register()` and at patch-application time inside `update()`. Throws `BonsaiRegistryError("INVALID_INPUT", ...)` synchronously.

| Field | Rule |
|-------|------|
| `model_id` | Non-empty string; no whitespace characters; unique in registry |
| `name` | Non-empty string |
| `size_class` | One of `"1.7B"`, `"4B"`, `"8B"` |
| `format` | One of `"gguf"`, `"mlx-1bit"` |
| `backend` | One of `"llama.cpp"`, `"prismml"`, `"mlx"` |
| `path_or_endpoint` | Non-empty string |
| `memory_estimate_mb` | Integer > 0 |
| `context_limit` | Integer ≥ 512 |
| `status` | One of the six `BonsaiModelStatus` values if provided |
| `capabilities` | Object with exactly the five boolean fields; all required |
| `license_metadata` | Object with `license` (non-empty string), `source_url` (non-empty string), `commercial_use` (boolean) |
| `error_reason` (patch) | May only be set when status is `"ERROR"` |

**Format / backend consistency rule (warning, not error):** If `format === "gguf"` and `backend === "mlx"`, or `format === "mlx-1bit"` and `backend === "llama.cpp"`, the registry logs a console warning but still registers the model. This allows future backends without breaking changes.

---

## 6. Availability Probing

### 6.1 Probe logic

```
checkAvailability(model_id):
  1. getOrThrow(model_id) → throws MODEL_NOT_FOUND if absent
  2. Determine probe kind from record.format:
       "gguf"     → file probe (checkFs(path_or_endpoint, "file"))
       "mlx-1bit" → directory probe (checkFs(path_or_endpoint, "dir"))
  3. Call checkFs — must never throw; catches all I/O errors internally
  4. If probe succeeds → newStatus = "AVAILABLE"
     If probe fails   → newStatus = "MISSING"
  5. If newStatus !== current status → call setStatus(model_id, newStatus)
  6. Emit model.registry.availability.checked event
  7. Return newStatus
```

### 6.2 Injectable `checkFs`

The factory accepts an optional `checkFs` callback for testability:

```typescript
export type CheckFsKind = "file" | "dir";

export type CheckFsFn = (path: string, kind: CheckFsKind) => Promise<boolean>;
```

**Default implementation** uses Node.js `fs/promises`:

```typescript
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";

const defaultCheckFs: CheckFsFn = async (path, kind) => {
  try {
    await access(path, constants.R_OK);
    if (kind === "dir") {
      const s = await stat(path);
      return s.isDirectory();
    }
    return true;
  } catch {
    return false;
  }
};
```

Tests pass a mock that returns `true` or `false` without touching disk.

---

## 7. Factory

### 7.1 Options

```typescript
export interface BonsaiModelRegistryOptions {
  /** EventBus for emitting model.registry.* events. Suppressed if absent. */
  bus?: EventBusApi;

  /**
   * Injectable file-system check. Defaults to Node's fs.access + fs.stat.
   * Pass a mock in tests to avoid real disk access.
   */
  checkFs?: CheckFsFn;
}
```

### 7.2 Signatures

```typescript
/** Create an empty registry. */
export function createBonsaiModelRegistry(
  options?: BonsaiModelRegistryOptions,
): BonsaiModelRegistryApi;

/**
 * Create a registry pre-populated with all six entries from BONSAI_CATALOGUE.
 * Each entry uses the catalogue's default_path as path_or_endpoint.
 * Status starts as REGISTERED (no availability probe on creation).
 */
export function createBonsaiModelRegistryWithCatalogue(
  options?: BonsaiModelRegistryOptions,
): BonsaiModelRegistryApi;
```

---

## 8. Built-in Catalogue

### 8.1 Catalogue entry type

```typescript
/** Catalogue entry. default_path is the expected relative install path. */
export interface BonsaiCatalogueEntry {
  readonly model_id: string;
  readonly name: string;
  readonly size_class: BonsaiSizeClass;
  readonly format: BonsaiModelFormat;
  readonly backend: BonsaiModelBackend;
  readonly default_path: string;
  readonly memory_estimate_mb: number;
  readonly context_limit: number;
  readonly capabilities: BonsaiModelCapabilities;
  readonly license_metadata: BonsaiLicenseMetadata;
}
```

### 8.2 Catalogue constant

```typescript
export const BONSAI_CATALOGUE: readonly BonsaiCatalogueEntry[] = [
  {
    model_id: "bonsai-8b-gguf",
    name: "Bonsai 8B GGUF",
    size_class: "8B",
    format: "gguf",
    backend: "llama.cpp",
    default_path: "models/bonsai-8b-q4_k_m.gguf",
    memory_estimate_mb: 4_800,
    context_limit: 8_192,
    capabilities: { completion: true, chat: true, code: true, reasoning: true, multilingual: false },
    license_metadata: {
      license: "Apache-2.0",
      source_url: "https://prismml.ai/models/bonsai",
      commercial_use: true,
    },
  },
  {
    model_id: "bonsai-4b-gguf",
    name: "Bonsai 4B GGUF",
    size_class: "4B",
    format: "gguf",
    backend: "llama.cpp",
    default_path: "models/bonsai-4b-q4_k_m.gguf",
    memory_estimate_mb: 2_400,
    context_limit: 8_192,
    capabilities: { completion: true, chat: true, code: true, reasoning: false, multilingual: false },
    license_metadata: {
      license: "Apache-2.0",
      source_url: "https://prismml.ai/models/bonsai",
      commercial_use: true,
    },
  },
  {
    model_id: "bonsai-1.7b-gguf",
    name: "Bonsai 1.7B GGUF",
    size_class: "1.7B",
    format: "gguf",
    backend: "llama.cpp",
    default_path: "models/bonsai-1.7b-q4_k_m.gguf",
    memory_estimate_mb: 1_100,
    context_limit: 4_096,
    capabilities: { completion: true, chat: true, code: false, reasoning: false, multilingual: false },
    license_metadata: {
      license: "Apache-2.0",
      source_url: "https://prismml.ai/models/bonsai",
      commercial_use: true,
    },
  },
  {
    model_id: "bonsai-8b-mlx-1bit",
    name: "Bonsai 8B MLX 1-bit",
    size_class: "8B",
    format: "mlx-1bit",
    backend: "mlx",
    default_path: "models/bonsai-8b-mlx-1bit",
    memory_estimate_mb: 1_100,
    context_limit: 8_192,
    capabilities: { completion: true, chat: true, code: true, reasoning: true, multilingual: false },
    license_metadata: {
      license: "Apache-2.0",
      source_url: "https://prismml.ai/models/bonsai",
      commercial_use: true,
    },
  },
  {
    model_id: "bonsai-4b-mlx-1bit",
    name: "Bonsai 4B MLX 1-bit",
    size_class: "4B",
    format: "mlx-1bit",
    backend: "mlx",
    default_path: "models/bonsai-4b-mlx-1bit",
    memory_estimate_mb: 600,
    context_limit: 8_192,
    capabilities: { completion: true, chat: true, code: true, reasoning: false, multilingual: false },
    license_metadata: {
      license: "Apache-2.0",
      source_url: "https://prismml.ai/models/bonsai",
      commercial_use: true,
    },
  },
  {
    model_id: "bonsai-1.7b-mlx-1bit",
    name: "Bonsai 1.7B MLX 1-bit",
    size_class: "1.7B",
    format: "mlx-1bit",
    backend: "mlx",
    default_path: "models/bonsai-1.7b-mlx-1bit",
    memory_estimate_mb: 300,
    context_limit: 4_096,
    capabilities: { completion: true, chat: true, code: false, reasoning: false, multilingual: false },
    license_metadata: {
      license: "Apache-2.0",
      source_url: "https://prismml.ai/models/bonsai",
      commercial_use: true,
    },
  },
];
```

---

## 9. Events

All events use `bus.publish(createRuntimeEvent({ ... })).catch(() => {})` — fire-and-forget.

### 9.1 Event taxonomy

```
model.registry.registered          → new model added
model.registry.updated             → metadata patched
model.registry.status.changed      → status transitioned
model.registry.availability.checked → availability probe completed
model.registry.removed             → model removed
```

### 9.2 Payloads

**`model.registry.registered`**
```typescript
{
  model_id: string;
  name: string;
  format: BonsaiModelFormat;
  backend: BonsaiModelBackend;
  size_class: BonsaiSizeClass;
  path_or_endpoint: string;
  status: BonsaiModelStatus;
}
```

**`model.registry.updated`**
```typescript
{
  model_id: string;
  patch: BonsaiModelPatch;   // the fields that changed
}
```

**`model.registry.status.changed`**
```typescript
{
  model_id: string;
  previous_status: BonsaiModelStatus;
  new_status: BonsaiModelStatus;
  error_reason: string | null;
}
```

**`model.registry.availability.checked`**
```typescript
{
  model_id: string;
  format: BonsaiModelFormat;
  path_or_endpoint: string;
  available: boolean;
  status: BonsaiModelStatus;  // AVAILABLE or MISSING
}
```

**`model.registry.removed`**
```typescript
{
  model_id: string;
}
```

---

## 10. Test Specification

### 10.1 File location

```
packages/model-registry/src/__tests__/registry.test.ts
```

### 10.2 Test setup

```typescript
function makeRegistry(checkFs?: CheckFsFn) {
  return createBonsaiModelRegistry({ checkFs });
}

const VALID_INPUT: BonsaiModelInput = {
  model_id: "test-model",
  name: "Test Model",
  size_class: "4B",
  format: "gguf",
  backend: "llama.cpp",
  path_or_endpoint: "/models/test.gguf",
  memory_estimate_mb: 2_400,
  context_limit: 4_096,
  capabilities: { completion: true, chat: true, code: false, reasoning: false, multilingual: false },
  license_metadata: { license: "MIT", source_url: "https://example.com", commercial_use: true },
  status: "REGISTERED",
  error_reason: null,
};
```

### 10.3 Registration tests

**`describe("register")`**

| Test | Input | Expected |
|------|-------|----------|
| registers valid model | `VALID_INPUT` | returns record with `registered_at` and `updated_at` |
| defaults status to REGISTERED | input without `status` | `record.status === "REGISTERED"` |
| throws MODEL_ALREADY_EXISTS on duplicate | register same model_id twice | `BonsaiRegistryError("MODEL_ALREADY_EXISTS")` |
| rejects empty model_id | `model_id: ""` | throws `INVALID_INPUT` |
| rejects model_id with whitespace | `model_id: "a b"` | throws `INVALID_INPUT` |
| rejects empty name | `name: ""` | throws `INVALID_INPUT` |
| rejects invalid size_class | `size_class: "3B"` | throws `INVALID_INPUT` |
| rejects invalid format | `format: "bin"` | throws `INVALID_INPUT` |
| rejects invalid backend | `backend: "vllm"` | throws `INVALID_INPUT` |
| rejects empty path_or_endpoint | `path_or_endpoint: ""` | throws `INVALID_INPUT` |
| rejects zero memory_estimate_mb | `memory_estimate_mb: 0` | throws `INVALID_INPUT` |
| rejects context_limit below 512 | `context_limit: 256` | throws `INVALID_INPUT` |
| emits model.registry.registered | valid input + bus | event published |
| sets registered_at to current time | valid input | `registered_at` within 100ms of Date.now() |

### 10.4 Query tests

**`describe("get and list")`**

| Test | Scenario | Expected |
|------|----------|----------|
| get returns record after register | registered model | non-null record |
| get returns null for unknown model_id | not registered | `null` |
| getOrThrow returns record | registered model | non-null record |
| getOrThrow throws MODEL_NOT_FOUND | not registered | `BonsaiRegistryError("MODEL_NOT_FOUND")` |
| list returns all when no filter | 3 models registered | array of length 3 |
| list returns empty array when empty | no models | `[]` |
| count returns correct total | 3 models | `3` |
| returned list is a snapshot | mutate returned array | registry unaffected |

### 10.5 Filter tests

**`describe("list — filters")`**

| Test | Filter | Models registered | Expected |
|------|--------|------------------|----------|
| filter by format gguf | `{ format: "gguf" }` | 2 gguf + 1 mlx | length 2 |
| filter by format mlx-1bit | `{ format: "mlx-1bit" }` | 2 gguf + 1 mlx | length 1 |
| filter by format array | `{ format: ["gguf", "mlx-1bit"] }` | 2 gguf + 1 mlx | length 3 |
| filter by size_class | `{ size_class: "4B" }` | one of each size | length 1 |
| filter by backend | `{ backend: "mlx" }` | 2 mlx + 1 llama.cpp | length 2 |
| filter by status | `{ status: "AVAILABLE" }` | 1 AVAILABLE + 2 REGISTERED | length 1 |
| filter by status array | `{ status: ["AVAILABLE", "MISSING"] }` | 1+1+1 | length 2 |
| filter by has_capability | `{ has_capability: "code" }` | 2 with code=true, 1 false | length 2 |
| filter by has_capability reasoning | `{ has_capability: "reasoning" }` | 1 with reasoning=true | length 1 |
| combined format + size_class filter | `{ format: "gguf", size_class: "8B" }` | mixed | length 1 |

### 10.6 Update and status tests

**`describe("update")`**

| Test | Scenario | Expected |
|------|----------|----------|
| updates path_or_endpoint | patch with new path | record reflects new path |
| updates memory_estimate_mb | patch with new MB | record reflects new value |
| updates updated_at | any patch | `updated_at > registered_at` |
| throws MODEL_NOT_FOUND | unknown model_id | `BonsaiRegistryError("MODEL_NOT_FOUND")` |
| throws INVALID_INPUT on bad patch | `memory_estimate_mb: 0` | throws |
| emits model.registry.updated | valid patch + bus | event with patch fields |

**`describe("setStatus")`**

| Test | Scenario | Expected |
|------|----------|----------|
| sets status to AVAILABLE | valid model | `record.status === "AVAILABLE"` |
| sets status to ERROR with reason | status ERROR + reason | `record.error_reason === reason` |
| clears error_reason when not ERROR | status → AVAILABLE | `record.error_reason === null` |
| emits status.changed when status changes | REGISTERED → AVAILABLE | event published |
| does not emit when status unchanged | REGISTERED → REGISTERED | event NOT published |
| throws MODEL_NOT_FOUND | unknown model_id | `BonsaiRegistryError("MODEL_NOT_FOUND")` |

### 10.7 Availability probe tests

**`describe("checkAvailability")`**

| Test | `checkFs` mock | format | Expected status |
|------|----------------|--------|-----------------|
| returns AVAILABLE when file exists | returns `true` | gguf | `"AVAILABLE"` |
| returns MISSING when file absent | returns `false` | gguf | `"MISSING"` |
| probes directory for mlx-1bit | receives `("path", "dir")` | mlx-1bit | called with kind "dir" |
| probes file for gguf | receives `("path", "file")` | gguf | called with kind "file" |
| updates model status to AVAILABLE | file exists | gguf | `get(id).status === "AVAILABLE"` |
| updates model status to MISSING | file absent | gguf | `get(id).status === "MISSING"` |
| emits availability.checked event | either result + bus | any | event published |
| throws MODEL_NOT_FOUND for unknown id | — | — | `BonsaiRegistryError("MODEL_NOT_FOUND")` |
| never throws on I/O error | `checkFs` throws | gguf | resolves `"MISSING"` |

**`describe("checkAllAvailability")`**

| Test | Scenario | Expected |
|------|----------|----------|
| returns Map with entry for every model | 3 registered | map size 3 |
| runs all probes concurrently | checkFs called per model | all models covered |
| captures individual failures safely | one checkFs rejects | map has MISSING for that model, others resolve |

### 10.8 Catalogue tests

**`describe("BONSAI_CATALOGUE")`**

| Test | Expected |
|------|----------|
| catalogue has exactly 6 entries | length 6 |
| all model_ids are unique | Set size equals length |
| contains all three size classes | "1.7B", "4B", "8B" each present |
| contains both formats | "gguf" and "mlx-1bit" each present |
| GGUF models use llama.cpp or prismml backend | none use "mlx" |
| MLX models use mlx backend | all mlx-1bit use "mlx" |
| all memory_estimate_mb are positive integers | all > 0 |
| all context_limit ≥ 512 | all ≥ 512 |
| 8B models have higher memory than 1.7B models | format-wise comparison |

**`describe("createBonsaiModelRegistryWithCatalogue")`**

| Test | Expected |
|------|----------|
| registry has 6 models after creation | `count() === 6` |
| each catalogue model_id is registered | `get(id)` non-null for all 6 |
| all models start with REGISTERED status | `list({ status: "REGISTERED" }).length === 6` |
| path_or_endpoint matches catalogue default_path | `record.path_or_endpoint === entry.default_path` |

### 10.9 Remove and clear tests

**`describe("remove and clear")`**

| Test | Expected |
|------|----------|
| remove returns true for registered model | `true` |
| remove returns false for unknown model_id | `false` |
| removed model is no longer returned by get | `get(id) === null` |
| removed model not in list | `list().length` decremented |
| emits model.registry.removed | remove + bus | event published |
| clear removes all models | `count() === 0` |

### 10.10 Required test count

Target: **≥ 50 tests** in this file. All pass with `pnpm vitest run packages/model-registry`.

---

## 11. Implementation Checklist

```
packages/model-registry/package.json
  [ ] name: "@menog-os/model-registry"
  [ ] dependencies: @menog-os/shared-types, @menog-os/event-bus
  [ ] type: "module"

packages/model-registry/tsconfig.json
  [ ] extends ../../tsconfig.base.json
  [ ] references shared-types, event-bus

packages/model-registry/src/index.ts
  [ ] BonsaiSizeClass union type
  [ ] BonsaiModelFormat union type
  [ ] BonsaiModelBackend union type
  [ ] BonsaiModelStatus union type
  [ ] BonsaiModelCapabilities interface
  [ ] BonsaiLicenseMetadata interface
  [ ] BonsaiModelRecord interface
  [ ] BonsaiModelInput type
  [ ] BonsaiModelPatch interface
  [ ] BonsaiModelFilter interface
  [ ] BonsaiRegistryErrorCode constant + type
  [ ] BonsaiRegistryError class
  [ ] BonsaiModelRegistryApi interface
  [ ] BonsaiCatalogueEntry interface
  [ ] BONSAI_CATALOGUE constant (6 entries)
  [ ] CheckFsKind type
  [ ] CheckFsFn type
  [ ] BonsaiModelRegistryOptions interface
  [ ] createBonsaiModelRegistry() factory
  [ ] createBonsaiModelRegistryWithCatalogue() factory
  [ ] defaultCheckFs (Node fs.access + fs.stat)
  [ ] validateInput() helper (throws INVALID_INPUT)
  [ ] matchesFilter() helper (used by list + count)
  [ ] register() — validate, store, emit
  [ ] update() — validate patch, apply, emit
  [ ] get() — synchronous, never throws
  [ ] getOrThrow() — throws MODEL_NOT_FOUND
  [ ] list() — filter + snapshot copy
  [ ] count() — no array allocation
  [ ] setStatus() — update + conditional emit
  [ ] checkAvailability() — probe, update, emit
  [ ] checkAllAvailability() — Promise.allSettled over all models
  [ ] remove() — delete, emit, return boolean
  [ ] clear() — Map.clear(), no events

packages/model-registry/src/__tests__/registry.test.ts
  [ ] registration: 14+ tests
  [ ] query (get/list): 8+ tests
  [ ] filter: 10+ tests
  [ ] update + setStatus: 11+ tests
  [ ] checkAvailability: 9+ tests
  [ ] checkAllAvailability: 3+ tests
  [ ] BONSAI_CATALOGUE: 9+ tests
  [ ] remove + clear: 6+ tests
```

---

## 12. Definition of Done

- [ ] `createBonsaiModelRegistry()` returns an empty registry
- [ ] `createBonsaiModelRegistryWithCatalogue()` returns registry with 6 pre-registered Bonsai models
- [ ] `register()` validates all fields and throws typed errors for invalid input
- [ ] `register()` throws `MODEL_ALREADY_EXISTS` on duplicate `model_id`
- [ ] `list(filter)` correctly applies all filter dimensions (format, backend, size_class, status, has_capability)
- [ ] `checkAvailability()` probes file for GGUF, directory for MLX; never throws; returns `MISSING` on I/O error
- [ ] `checkAllAvailability()` runs all probes concurrently; individual failures do not block others
- [ ] `setStatus()` emits `model.registry.status.changed` only when the status actually transitions
- [ ] All five event types are emitted with correct payloads via the injected bus
- [ ] `checkFs` is fully injectable — test suite has zero real file-system access
- [ ] `pnpm vitest run packages/model-registry` exits 0 with ≥ 50 tests passing
- [ ] Root `tsconfig.json` references `packages/model-registry`
- [ ] `vitest.config.ts` resolves `@menog-os/model-registry` alias
