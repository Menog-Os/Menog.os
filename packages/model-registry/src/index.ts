import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import type { EventBusApi } from "@menog-os/event-bus";
import { createRuntimeEvent } from "@menog-os/event-bus";

// ── Union types ───────────────────────────────────────────────────────────────

export type BonsaiSizeClass = "1.7B" | "4B" | "8B";

export type BonsaiModelFormat = "gguf" | "mlx-1bit";

export type BonsaiModelBackend = "llama.cpp" | "prismml" | "mlx";

export type BonsaiModelStatus =
  | "REGISTERED"
  | "AVAILABLE"
  | "MISSING"
  | "LOADING"
  | "ACTIVE"
  | "ERROR";

// ── Sub-object types ──────────────────────────────────────────────────────────

export interface BonsaiModelCapabilities {
  readonly completion: boolean;
  readonly chat: boolean;
  readonly code: boolean;
  readonly reasoning: boolean;
  readonly multilingual: boolean;
}

export interface BonsaiLicenseMetadata {
  readonly license: string;
  readonly source_url: string;
  readonly commercial_use: boolean;
}

// ── Core record ───────────────────────────────────────────────────────────────

export interface BonsaiModelRecord {
  // immutable
  readonly model_id: string;
  readonly name: string;
  readonly size_class: BonsaiSizeClass;
  readonly format: BonsaiModelFormat;
  readonly backend: BonsaiModelBackend;
  readonly capabilities: BonsaiModelCapabilities;
  readonly license_metadata: BonsaiLicenseMetadata;
  readonly registered_at: number;

  // mutable
  path_or_endpoint: string;
  memory_estimate_mb: number;
  context_limit: number;
  status: BonsaiModelStatus;
  updated_at: number;
  error_reason: string | null;
}

// ── Input and patch types ─────────────────────────────────────────────────────

export type BonsaiModelInput = Omit<BonsaiModelRecord, "registered_at" | "updated_at"> & {
  status?: BonsaiModelStatus;
  error_reason?: string | null;
};

export interface BonsaiModelPatch {
  path_or_endpoint?: string;
  memory_estimate_mb?: number;
  context_limit?: number;
  status?: BonsaiModelStatus;
  error_reason?: string | null;
}

export interface BonsaiModelFilter {
  size_class?: BonsaiSizeClass | BonsaiSizeClass[];
  format?: BonsaiModelFormat | BonsaiModelFormat[];
  backend?: BonsaiModelBackend | BonsaiModelBackend[];
  status?: BonsaiModelStatus | BonsaiModelStatus[];
  has_capability?: keyof BonsaiModelCapabilities;
}

// ── Error ─────────────────────────────────────────────────────────────────────

export const BonsaiRegistryErrorCode = {
  MODEL_NOT_FOUND: "MODEL_NOT_FOUND",
  MODEL_ALREADY_EXISTS: "MODEL_ALREADY_EXISTS",
  INVALID_INPUT: "INVALID_INPUT",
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

// ── Registry API ──────────────────────────────────────────────────────────────

export interface BonsaiModelRegistryApi {
  register(input: BonsaiModelInput): BonsaiModelRecord;
  update(model_id: string, patch: BonsaiModelPatch): BonsaiModelRecord;
  get(model_id: string): BonsaiModelRecord | null;
  getOrThrow(model_id: string): BonsaiModelRecord;
  list(filter?: BonsaiModelFilter): readonly BonsaiModelRecord[];
  count(filter?: BonsaiModelFilter): number;
  setStatus(model_id: string, status: BonsaiModelStatus, errorReason?: string): BonsaiModelRecord;
  checkAvailability(model_id: string): Promise<BonsaiModelStatus>;
  checkAllAvailability(): Promise<Map<string, BonsaiModelStatus>>;
  remove(model_id: string): boolean;
  clear(): void;
}

// ── Catalogue types ───────────────────────────────────────────────────────────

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

// ── CheckFs ───────────────────────────────────────────────────────────────────

export type CheckFsKind = "file" | "dir";

export type CheckFsFn = (path: string, kind: CheckFsKind) => Promise<boolean>;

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

// ── Factory options ───────────────────────────────────────────────────────────

export interface BonsaiModelRegistryOptions {
  bus?: EventBusApi;
  checkFs?: CheckFsFn;
}

// ── BONSAI_CATALOGUE ──────────────────────────────────────────────────────────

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

// ── Validation ────────────────────────────────────────────────────────────────

const VALID_SIZE_CLASSES: readonly BonsaiSizeClass[] = ["1.7B", "4B", "8B"];
const VALID_FORMATS: readonly BonsaiModelFormat[] = ["gguf", "mlx-1bit"];
const VALID_BACKENDS: readonly BonsaiModelBackend[] = ["llama.cpp", "prismml", "mlx"];
const VALID_STATUSES: readonly BonsaiModelStatus[] = [
  "REGISTERED", "AVAILABLE", "MISSING", "LOADING", "ACTIVE", "ERROR",
];

function invalid(msg: string, model_id?: string): never {
  throw new BonsaiRegistryError("INVALID_INPUT", `INVALID_INPUT: ${msg}`, model_id);
}

function validateInput(input: BonsaiModelInput, existingIds: Set<string>): void {
  const id = input.model_id;

  if (!id || /\s/.test(id)) {
    invalid("model_id must be a non-empty string with no whitespace");
  }
  if (existingIds.has(id)) {
    throw new BonsaiRegistryError("MODEL_ALREADY_EXISTS", `MODEL_ALREADY_EXISTS: Model already registered: ${id}`, id);
  }
  if (!input.name || input.name.trim() === "") {
    invalid("name must be a non-empty string", id);
  }
  if (!VALID_SIZE_CLASSES.includes(input.size_class as BonsaiSizeClass)) {
    invalid(`size_class must be one of ${VALID_SIZE_CLASSES.join(", ")}`, id);
  }
  if (!VALID_FORMATS.includes(input.format as BonsaiModelFormat)) {
    invalid(`format must be one of ${VALID_FORMATS.join(", ")}`, id);
  }
  if (!VALID_BACKENDS.includes(input.backend as BonsaiModelBackend)) {
    invalid(`backend must be one of ${VALID_BACKENDS.join(", ")}`, id);
  }
  if (!input.path_or_endpoint || input.path_or_endpoint.trim() === "") {
    invalid("path_or_endpoint must be a non-empty string", id);
  }
  if (!Number.isInteger(input.memory_estimate_mb) || input.memory_estimate_mb <= 0) {
    invalid("memory_estimate_mb must be a positive integer", id);
  }
  if (!Number.isInteger(input.context_limit) || input.context_limit < 512) {
    invalid("context_limit must be an integer >= 512", id);
  }
  if (input.status !== undefined && !VALID_STATUSES.includes(input.status)) {
    invalid(`status must be one of ${VALID_STATUSES.join(", ")}`, id);
  }
  validateCapabilities(input.capabilities, id);
  validateLicenseMetadata(input.license_metadata, id);

  // Warn on format/backend inconsistency (not an error)
  if (
    (input.format === "gguf" && input.backend === "mlx") ||
    (input.format === "mlx-1bit" && input.backend === "llama.cpp")
  ) {
    console.warn(
      `[model-registry] Warning: format "${input.format}" and backend "${input.backend}" are an unusual combination for model ${id}`,
    );
  }
}

function validateCapabilities(caps: unknown, model_id: string): void {
  if (!caps || typeof caps !== "object") {
    invalid("capabilities must be an object", model_id);
  }
  const c = caps as Record<string, unknown>;
  const required = ["completion", "chat", "code", "reasoning", "multilingual"] as const;
  for (const key of required) {
    if (typeof c[key] !== "boolean") {
      invalid(`capabilities.${key} must be a boolean`, model_id);
    }
  }
}

function validateLicenseMetadata(meta: unknown, model_id: string): void {
  if (!meta || typeof meta !== "object") {
    invalid("license_metadata must be an object", model_id);
  }
  const m = meta as Record<string, unknown>;
  if (!m.license || typeof m.license !== "string" || m.license.trim() === "") {
    invalid("license_metadata.license must be a non-empty string", model_id);
  }
  if (!m.source_url || typeof m.source_url !== "string" || m.source_url.trim() === "") {
    invalid("license_metadata.source_url must be a non-empty string", model_id);
  }
  if (typeof m.commercial_use !== "boolean") {
    invalid("license_metadata.commercial_use must be a boolean", model_id);
  }
}

function validatePatch(patch: BonsaiModelPatch, model_id: string): void {
  if (patch.path_or_endpoint !== undefined) {
    if (!patch.path_or_endpoint || patch.path_or_endpoint.trim() === "") {
      invalid("path_or_endpoint must be a non-empty string", model_id);
    }
  }
  if (patch.memory_estimate_mb !== undefined) {
    if (!Number.isInteger(patch.memory_estimate_mb) || patch.memory_estimate_mb <= 0) {
      invalid("memory_estimate_mb must be a positive integer", model_id);
    }
  }
  if (patch.context_limit !== undefined) {
    if (!Number.isInteger(patch.context_limit) || patch.context_limit < 512) {
      invalid("context_limit must be an integer >= 512", model_id);
    }
  }
  if (patch.status !== undefined && !VALID_STATUSES.includes(patch.status)) {
    invalid(`status must be one of ${VALID_STATUSES.join(", ")}`, model_id);
  }
  if (patch.error_reason !== undefined && patch.error_reason !== null) {
    if (patch.status !== undefined && patch.status !== "ERROR") {
      invalid("error_reason may only be set when status is ERROR", model_id);
    }
  }
}

// ── Filter matching ───────────────────────────────────────────────────────────

function toArray<T>(val: T | T[]): T[] {
  return Array.isArray(val) ? val : [val];
}

function matchesFilter(record: BonsaiModelRecord, filter: BonsaiModelFilter): boolean {
  if (filter.size_class !== undefined) {
    if (!toArray(filter.size_class).includes(record.size_class)) return false;
  }
  if (filter.format !== undefined) {
    if (!toArray(filter.format).includes(record.format)) return false;
  }
  if (filter.backend !== undefined) {
    if (!toArray(filter.backend).includes(record.backend)) return false;
  }
  if (filter.status !== undefined) {
    if (!toArray(filter.status).includes(record.status)) return false;
  }
  if (filter.has_capability !== undefined) {
    if (!record.capabilities[filter.has_capability]) return false;
  }
  return true;
}

// ── Factory ───────────────────────────────────────────────────────────────────

function publish(bus: EventBusApi | undefined, type: string, payload: unknown): void {
  if (!bus) return;
  bus
    .publish(createRuntimeEvent({ type, source: "model-registry", payload }))
    .catch(() => {});
}

export function createBonsaiModelRegistry(
  options: BonsaiModelRegistryOptions = {},
): BonsaiModelRegistryApi {
  const { bus, checkFs = defaultCheckFs } = options;
  const store = new Map<string, BonsaiModelRecord>();

  function register(input: BonsaiModelInput): BonsaiModelRecord {
    validateInput(input, new Set(store.keys()));

    const now = Date.now();
    const record: BonsaiModelRecord = {
      model_id: input.model_id,
      name: input.name,
      size_class: input.size_class,
      format: input.format,
      backend: input.backend,
      capabilities: { ...input.capabilities },
      license_metadata: { ...input.license_metadata },
      registered_at: now,
      path_or_endpoint: input.path_or_endpoint,
      memory_estimate_mb: input.memory_estimate_mb,
      context_limit: input.context_limit,
      status: input.status ?? "REGISTERED",
      updated_at: now,
      error_reason: input.error_reason ?? null,
    };

    store.set(record.model_id, record);

    publish(bus, "model.registry.registered", {
      model_id: record.model_id,
      name: record.name,
      format: record.format,
      backend: record.backend,
      size_class: record.size_class,
      path_or_endpoint: record.path_or_endpoint,
      status: record.status,
    });

    return record;
  }

  function update(model_id: string, patch: BonsaiModelPatch): BonsaiModelRecord {
    const record = store.get(model_id);
    if (!record) {
      throw new BonsaiRegistryError("MODEL_NOT_FOUND", `MODEL_NOT_FOUND: Model not found: ${model_id}`, model_id);
    }

    validatePatch(patch, model_id);

    if (patch.path_or_endpoint !== undefined) record.path_or_endpoint = patch.path_or_endpoint;
    if (patch.memory_estimate_mb !== undefined) record.memory_estimate_mb = patch.memory_estimate_mb;
    if (patch.context_limit !== undefined) record.context_limit = patch.context_limit;
    if (patch.status !== undefined) record.status = patch.status;
    if (patch.error_reason !== undefined) record.error_reason = patch.error_reason;
    record.updated_at = Date.now();

    publish(bus, "model.registry.updated", { model_id, patch });

    return record;
  }

  function get(model_id: string): BonsaiModelRecord | null {
    return store.get(model_id) ?? null;
  }

  function getOrThrow(model_id: string): BonsaiModelRecord {
    const record = store.get(model_id);
    if (!record) {
      throw new BonsaiRegistryError("MODEL_NOT_FOUND", `MODEL_NOT_FOUND: Model not found: ${model_id}`, model_id);
    }
    return record;
  }

  function list(filter?: BonsaiModelFilter): readonly BonsaiModelRecord[] {
    const all = Array.from(store.values());
    if (!filter) return all;
    return all.filter((r) => matchesFilter(r, filter));
  }

  function count(filter?: BonsaiModelFilter): number {
    if (!filter) return store.size;
    let n = 0;
    for (const record of store.values()) {
      if (matchesFilter(record, filter)) n++;
    }
    return n;
  }

  function setStatus(
    model_id: string,
    status: BonsaiModelStatus,
    errorReason?: string,
  ): BonsaiModelRecord {
    const record = store.get(model_id);
    if (!record) {
      throw new BonsaiRegistryError("MODEL_NOT_FOUND", `MODEL_NOT_FOUND: Model not found: ${model_id}`, model_id);
    }

    const previousStatus = record.status;
    const changed = previousStatus !== status;

    record.status = status;
    record.error_reason = status === "ERROR" ? (errorReason ?? null) : null;
    record.updated_at = Date.now();

    if (changed) {
      publish(bus, "model.registry.status.changed", {
        model_id,
        previous_status: previousStatus,
        new_status: status,
        error_reason: record.error_reason,
      });
    }

    return record;
  }

  async function checkAvailability(model_id: string): Promise<BonsaiModelStatus> {
    const record = getOrThrow(model_id);

    const kind: CheckFsKind = record.format === "mlx-1bit" ? "dir" : "file";
    let available = false;
    try {
      available = await checkFs(record.path_or_endpoint, kind);
    } catch {
      available = false;
    }

    const newStatus: BonsaiModelStatus = available ? "AVAILABLE" : "MISSING";

    if (record.status !== newStatus) {
      setStatus(model_id, newStatus);
    }

    publish(bus, "model.registry.availability.checked", {
      model_id,
      format: record.format,
      path_or_endpoint: record.path_or_endpoint,
      available,
      status: newStatus,
    });

    return newStatus;
  }

  async function checkAllAvailability(): Promise<Map<string, BonsaiModelStatus>> {
    const ids = Array.from(store.keys());
    const results = await Promise.allSettled(ids.map((id) => checkAvailability(id)));
    const map = new Map<string, BonsaiModelStatus>();
    for (let i = 0; i < ids.length; i++) {
      const result = results[i];
      map.set(ids[i], result.status === "fulfilled" ? result.value : "MISSING");
    }
    return map;
  }

  function remove(model_id: string): boolean {
    const existed = store.has(model_id);
    if (existed) {
      store.delete(model_id);
      publish(bus, "model.registry.removed", { model_id });
    }
    return existed;
  }

  function clear(): void {
    store.clear();
  }

  return {
    register,
    update,
    get,
    getOrThrow,
    list,
    count,
    setStatus,
    checkAvailability,
    checkAllAvailability,
    remove,
    clear,
  };
}

export function createBonsaiModelRegistryWithCatalogue(
  options: BonsaiModelRegistryOptions = {},
): BonsaiModelRegistryApi {
  const registry = createBonsaiModelRegistry(options);
  for (const entry of BONSAI_CATALOGUE) {
    registry.register({
      model_id: entry.model_id,
      name: entry.name,
      size_class: entry.size_class,
      format: entry.format,
      backend: entry.backend,
      path_or_endpoint: entry.default_path,
      memory_estimate_mb: entry.memory_estimate_mb,
      context_limit: entry.context_limit,
      capabilities: entry.capabilities,
      license_metadata: entry.license_metadata,
      status: "REGISTERED",
      error_reason: null,
    });
  }
  return registry;
}
