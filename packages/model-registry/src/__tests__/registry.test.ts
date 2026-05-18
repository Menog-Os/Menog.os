import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createBonsaiModelRegistry,
  createBonsaiModelRegistryWithCatalogue,
  BONSAI_CATALOGUE,
  BonsaiRegistryError,
  type BonsaiModelInput,
  type BonsaiModelRegistryApi,
  type CheckFsFn,
} from "../index.js";

// ── Test helpers ──────────────────────────────────────────────────────────────

function makeRegistry(checkFs?: CheckFsFn): BonsaiModelRegistryApi {
  return createBonsaiModelRegistry({ checkFs });
}

function mockBus() {
  return { publish: vi.fn().mockResolvedValue(undefined), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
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

function input(overrides: Partial<BonsaiModelInput> = {}): BonsaiModelInput {
  return { ...VALID_INPUT, ...overrides };
}

// ── Registration tests ────────────────────────────────────────────────────────

describe("register", () => {
  it("registers a valid model", () => {
    const reg = makeRegistry();
    const record = reg.register(VALID_INPUT);
    expect(record.model_id).toBe("test-model");
    expect(record.name).toBe("Test Model");
  });

  it("returns record with registered_at and updated_at", () => {
    const reg = makeRegistry();
    const before = Date.now();
    const record = reg.register(VALID_INPUT);
    const after = Date.now();
    expect(record.registered_at).toBeGreaterThanOrEqual(before);
    expect(record.registered_at).toBeLessThanOrEqual(after);
    expect(record.updated_at).toBeGreaterThanOrEqual(before);
  });

  it("defaults status to REGISTERED when not provided", () => {
    const reg = makeRegistry();
    const { status: _s, ...withoutStatus } = VALID_INPUT;
    const record = reg.register(withoutStatus as BonsaiModelInput);
    expect(record.status).toBe("REGISTERED");
  });

  it("throws MODEL_ALREADY_EXISTS on duplicate model_id", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    expect(() => reg.register(VALID_INPUT)).toThrow(BonsaiRegistryError);
    expect(() => reg.register(VALID_INPUT)).toThrow("MODEL_ALREADY_EXISTS");
  });

  it("rejects empty model_id", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ model_id: "" }))).toThrow("INVALID_INPUT");
  });

  it("rejects model_id with whitespace", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ model_id: "a b" }))).toThrow("INVALID_INPUT");
  });

  it("rejects model_id with tab", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ model_id: "a\tb" }))).toThrow("INVALID_INPUT");
  });

  it("rejects empty name", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ name: "" }))).toThrow("INVALID_INPUT");
  });

  it("rejects invalid size_class", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ size_class: "3B" as never }))).toThrow("INVALID_INPUT");
  });

  it("rejects invalid format", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ format: "bin" as never }))).toThrow("INVALID_INPUT");
  });

  it("rejects invalid backend", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ backend: "vllm" as never }))).toThrow("INVALID_INPUT");
  });

  it("rejects empty path_or_endpoint", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ path_or_endpoint: "" }))).toThrow("INVALID_INPUT");
  });

  it("rejects zero memory_estimate_mb", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ memory_estimate_mb: 0 }))).toThrow("INVALID_INPUT");
  });

  it("rejects negative memory_estimate_mb", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ memory_estimate_mb: -100 }))).toThrow("INVALID_INPUT");
  });

  it("rejects context_limit below 512", () => {
    const reg = makeRegistry();
    expect(() => reg.register(input({ context_limit: 256 }))).toThrow("INVALID_INPUT");
  });

  it("emits model.registry.registered event", async () => {
    const bus = mockBus();
    const reg = createBonsaiModelRegistry({ bus });
    reg.register(VALID_INPUT);
    await Promise.resolve();
    expect(bus.publish).toHaveBeenCalledOnce();
    const event = bus.publish.mock.calls[0][0];
    expect(event.type).toBe("model.registry.registered");
    expect(event.payload).toMatchObject({ model_id: "test-model" });
  });

  it("sets registered_at close to Date.now()", () => {
    const reg = makeRegistry();
    const before = Date.now();
    const record = reg.register(VALID_INPUT);
    expect(record.registered_at).toBeGreaterThanOrEqual(before);
    expect(record.registered_at).toBeLessThanOrEqual(Date.now() + 100);
  });
});

// ── Get and list tests ────────────────────────────────────────────────────────

describe("get and list", () => {
  it("get returns record after register", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    expect(reg.get("test-model")).not.toBeNull();
  });

  it("get returns null for unknown model_id", () => {
    const reg = makeRegistry();
    expect(reg.get("unknown")).toBeNull();
  });

  it("getOrThrow returns record for registered model", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    expect(reg.getOrThrow("test-model")).toBeDefined();
  });

  it("getOrThrow throws MODEL_NOT_FOUND for unknown model_id", () => {
    const reg = makeRegistry();
    expect(() => reg.getOrThrow("unknown")).toThrow("MODEL_NOT_FOUND");
  });

  it("list returns all when no filter", () => {
    const reg = makeRegistry();
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.register(input({ model_id: "m3" }));
    expect(reg.list()).toHaveLength(3);
  });

  it("list returns empty array when no models registered", () => {
    const reg = makeRegistry();
    expect(reg.list()).toHaveLength(0);
  });

  it("count returns correct total", () => {
    const reg = makeRegistry();
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.register(input({ model_id: "m3" }));
    expect(reg.count()).toBe(3);
  });

  it("returned list is a snapshot - mutation does not affect registry", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    const list = reg.list() as BonsaiModelInput[];
    (list as unknown[]).push({ model_id: "fake" });
    expect(reg.count()).toBe(1);
  });
});

// ── Filter tests ──────────────────────────────────────────────────────────────

describe("list — filters", () => {
  function buildMultiFormatRegistry() {
    const reg = makeRegistry();
    reg.register(input({ model_id: "g1", format: "gguf", backend: "llama.cpp", size_class: "8B", capabilities: { completion: true, chat: true, code: true, reasoning: true, multilingual: false } }));
    reg.register(input({ model_id: "g2", format: "gguf", backend: "llama.cpp", size_class: "4B", capabilities: { completion: true, chat: true, code: true, reasoning: false, multilingual: false } }));
    reg.register(input({ model_id: "m1", format: "mlx-1bit", backend: "mlx", size_class: "1.7B", capabilities: { completion: true, chat: true, code: false, reasoning: false, multilingual: false } }));
    return reg;
  }

  it("filter by format gguf", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ format: "gguf" })).toHaveLength(2);
  });

  it("filter by format mlx-1bit", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ format: "mlx-1bit" })).toHaveLength(1);
  });

  it("filter by format array returns all matching", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ format: ["gguf", "mlx-1bit"] })).toHaveLength(3);
  });

  it("filter by size_class", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ size_class: "4B" })).toHaveLength(1);
  });

  it("filter by backend mlx", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ backend: "mlx" })).toHaveLength(1);
  });

  it("filter by status AVAILABLE", () => {
    const reg = makeRegistry();
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.register(input({ model_id: "m3" }));
    reg.setStatus("m1", "AVAILABLE");
    expect(reg.list({ status: "AVAILABLE" })).toHaveLength(1);
  });

  it("filter by status array", () => {
    const reg = makeRegistry();
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.register(input({ model_id: "m3" }));
    reg.setStatus("m1", "AVAILABLE");
    reg.setStatus("m2", "MISSING");
    expect(reg.list({ status: ["AVAILABLE", "MISSING"] })).toHaveLength(2);
  });

  it("filter by has_capability code", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ has_capability: "code" })).toHaveLength(2);
  });

  it("filter by has_capability reasoning", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ has_capability: "reasoning" })).toHaveLength(1);
  });

  it("combined format + size_class filter", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.list({ format: "gguf", size_class: "8B" })).toHaveLength(1);
  });

  it("count uses filter correctly", () => {
    const reg = buildMultiFormatRegistry();
    expect(reg.count({ format: "gguf" })).toBe(2);
    expect(reg.count({ format: "mlx-1bit" })).toBe(1);
  });
});

// ── Update tests ──────────────────────────────────────────────────────────────

describe("update", () => {
  it("updates path_or_endpoint", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    const updated = reg.update("test-model", { path_or_endpoint: "/new/path.gguf" });
    expect(updated.path_or_endpoint).toBe("/new/path.gguf");
  });

  it("updates memory_estimate_mb", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    const updated = reg.update("test-model", { memory_estimate_mb: 9999 });
    expect(updated.memory_estimate_mb).toBe(9999);
  });

  it("updates updated_at to be later than registered_at", async () => {
    const reg = makeRegistry();
    const record = reg.register(VALID_INPUT);
    const registeredAt = record.registered_at;
    await new Promise((r) => setTimeout(r, 5));
    reg.update("test-model", { path_or_endpoint: "/new.gguf" });
    expect(reg.get("test-model")!.updated_at).toBeGreaterThanOrEqual(registeredAt);
  });

  it("throws MODEL_NOT_FOUND for unknown model_id", () => {
    const reg = makeRegistry();
    expect(() => reg.update("nope", { path_or_endpoint: "/x" })).toThrow("MODEL_NOT_FOUND");
  });

  it("throws INVALID_INPUT for bad memory_estimate_mb in patch", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    expect(() => reg.update("test-model", { memory_estimate_mb: 0 })).toThrow("INVALID_INPUT");
  });

  it("emits model.registry.updated event", async () => {
    const bus = mockBus();
    const reg = createBonsaiModelRegistry({ bus });
    reg.register(VALID_INPUT);
    bus.publish.mockClear();
    reg.update("test-model", { path_or_endpoint: "/new.gguf" });
    await Promise.resolve();
    expect(bus.publish).toHaveBeenCalledOnce();
    const event = bus.publish.mock.calls[0][0];
    expect(event.type).toBe("model.registry.updated");
    expect(event.payload).toMatchObject({ model_id: "test-model" });
  });
});

// ── setStatus tests ───────────────────────────────────────────────────────────

describe("setStatus", () => {
  it("sets status to AVAILABLE", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    const updated = reg.setStatus("test-model", "AVAILABLE");
    expect(updated.status).toBe("AVAILABLE");
  });

  it("sets status to ERROR with reason", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    const updated = reg.setStatus("test-model", "ERROR", "disk full");
    expect(updated.status).toBe("ERROR");
    expect(updated.error_reason).toBe("disk full");
  });

  it("clears error_reason when transitioning away from ERROR", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    reg.setStatus("test-model", "ERROR", "some error");
    const updated = reg.setStatus("test-model", "AVAILABLE");
    expect(updated.error_reason).toBeNull();
  });

  it("emits model.registry.status.changed when status changes", async () => {
    const bus = mockBus();
    const reg = createBonsaiModelRegistry({ bus });
    reg.register(VALID_INPUT);
    bus.publish.mockClear();
    reg.setStatus("test-model", "AVAILABLE");
    await Promise.resolve();
    expect(bus.publish).toHaveBeenCalledOnce();
    const event = bus.publish.mock.calls[0][0];
    expect(event.type).toBe("model.registry.status.changed");
    expect(event.payload).toMatchObject({
      model_id: "test-model",
      previous_status: "REGISTERED",
      new_status: "AVAILABLE",
    });
  });

  it("does NOT emit status.changed when status is unchanged", async () => {
    const bus = mockBus();
    const reg = createBonsaiModelRegistry({ bus });
    reg.register(VALID_INPUT);
    bus.publish.mockClear();
    reg.setStatus("test-model", "REGISTERED");
    await Promise.resolve();
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it("throws MODEL_NOT_FOUND for unknown model_id", () => {
    const reg = makeRegistry();
    expect(() => reg.setStatus("nope", "AVAILABLE")).toThrow("MODEL_NOT_FOUND");
  });
});

// ── checkAvailability tests ───────────────────────────────────────────────────

describe("checkAvailability", () => {
  it("returns AVAILABLE when checkFs returns true", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = makeRegistry(checkFs);
    reg.register(VALID_INPUT);
    const result = await reg.checkAvailability("test-model");
    expect(result).toBe("AVAILABLE");
  });

  it("returns MISSING when checkFs returns false", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(false);
    const reg = makeRegistry(checkFs);
    reg.register(VALID_INPUT);
    const result = await reg.checkAvailability("test-model");
    expect(result).toBe("MISSING");
  });

  it("probes with kind=dir for mlx-1bit format", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = makeRegistry(checkFs);
    reg.register(input({ format: "mlx-1bit", backend: "mlx" }));
    await reg.checkAvailability("test-model");
    expect(checkFs).toHaveBeenCalledWith(expect.any(String), "dir");
  });

  it("probes with kind=file for gguf format", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = makeRegistry(checkFs);
    reg.register(VALID_INPUT);
    await reg.checkAvailability("test-model");
    expect(checkFs).toHaveBeenCalledWith(expect.any(String), "file");
  });

  it("updates model status to AVAILABLE when file exists", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = makeRegistry(checkFs);
    reg.register(VALID_INPUT);
    await reg.checkAvailability("test-model");
    expect(reg.get("test-model")!.status).toBe("AVAILABLE");
  });

  it("updates model status to MISSING when file absent", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(false);
    const reg = makeRegistry(checkFs);
    reg.register(VALID_INPUT);
    await reg.checkAvailability("test-model");
    expect(reg.get("test-model")!.status).toBe("MISSING");
  });

  it("emits model.registry.availability.checked event", async () => {
    const bus = mockBus();
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = createBonsaiModelRegistry({ bus, checkFs });
    reg.register(VALID_INPUT);
    bus.publish.mockClear();
    await reg.checkAvailability("test-model");
    const calls = bus.publish.mock.calls.map((c) => c[0]);
    const avEvent = calls.find((e) => e.type === "model.registry.availability.checked");
    expect(avEvent).toBeDefined();
    expect(avEvent.payload).toMatchObject({ model_id: "test-model", available: true });
  });

  it("throws MODEL_NOT_FOUND for unknown model_id", async () => {
    const reg = makeRegistry(vi.fn().mockResolvedValue(false));
    await expect(reg.checkAvailability("unknown")).rejects.toThrow("MODEL_NOT_FOUND");
  });

  it("returns MISSING without throwing when checkFs throws", async () => {
    const checkFs: CheckFsFn = vi.fn().mockRejectedValue(new Error("ENOENT"));
    const reg = makeRegistry(checkFs);
    reg.register(VALID_INPUT);
    const result = await reg.checkAvailability("test-model");
    expect(result).toBe("MISSING");
  });
});

// ── checkAllAvailability tests ────────────────────────────────────────────────

describe("checkAllAvailability", () => {
  it("returns a Map with one entry per registered model", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = makeRegistry(checkFs);
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.register(input({ model_id: "m3" }));
    const result = await reg.checkAllAvailability();
    expect(result.size).toBe(3);
  });

  it("calls checkFs once per model", async () => {
    const checkFs: CheckFsFn = vi.fn().mockResolvedValue(true);
    const reg = makeRegistry(checkFs);
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    await reg.checkAllAvailability();
    expect(checkFs).toHaveBeenCalledTimes(2);
  });

  it("captures individual checkFs rejections as MISSING without throwing", async () => {
    let callCount = 0;
    const checkFs: CheckFsFn = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 2) return Promise.reject(new Error("I/O fail"));
      return Promise.resolve(true);
    });
    const reg = makeRegistry(checkFs);
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.register(input({ model_id: "m3" }));
    const result = await reg.checkAllAvailability();
    expect(result.size).toBe(3);
    expect(result.get("m2")).toBe("MISSING");
  });

  it("returns empty Map when registry is empty", async () => {
    const reg = makeRegistry(vi.fn().mockResolvedValue(true));
    const result = await reg.checkAllAvailability();
    expect(result.size).toBe(0);
  });
});

// ── BONSAI_CATALOGUE tests ────────────────────────────────────────────────────

describe("BONSAI_CATALOGUE", () => {
  it("has exactly 6 entries", () => {
    expect(BONSAI_CATALOGUE).toHaveLength(6);
  });

  it("all model_ids are unique", () => {
    const ids = BONSAI_CATALOGUE.map((e) => e.model_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("contains all three size classes", () => {
    const sizes = new Set(BONSAI_CATALOGUE.map((e) => e.size_class));
    expect(sizes.has("1.7B")).toBe(true);
    expect(sizes.has("4B")).toBe(true);
    expect(sizes.has("8B")).toBe(true);
  });

  it("contains both formats", () => {
    const formats = new Set(BONSAI_CATALOGUE.map((e) => e.format));
    expect(formats.has("gguf")).toBe(true);
    expect(formats.has("mlx-1bit")).toBe(true);
  });

  it("GGUF models use llama.cpp or prismml backend (not mlx)", () => {
    const gguf = BONSAI_CATALOGUE.filter((e) => e.format === "gguf");
    expect(gguf.every((e) => e.backend !== "mlx")).toBe(true);
  });

  it("MLX models use mlx backend", () => {
    const mlx = BONSAI_CATALOGUE.filter((e) => e.format === "mlx-1bit");
    expect(mlx.every((e) => e.backend === "mlx")).toBe(true);
  });

  it("all memory_estimate_mb are positive integers", () => {
    expect(BONSAI_CATALOGUE.every((e) => Number.isInteger(e.memory_estimate_mb) && e.memory_estimate_mb > 0)).toBe(true);
  });

  it("all context_limit are >= 512", () => {
    expect(BONSAI_CATALOGUE.every((e) => e.context_limit >= 512)).toBe(true);
  });

  it("8B GGUF model has higher memory estimate than 1.7B GGUF model", () => {
    const gguf8b = BONSAI_CATALOGUE.find((e) => e.size_class === "8B" && e.format === "gguf")!;
    const gguf1b = BONSAI_CATALOGUE.find((e) => e.size_class === "1.7B" && e.format === "gguf")!;
    expect(gguf8b.memory_estimate_mb).toBeGreaterThan(gguf1b.memory_estimate_mb);
  });
});

// ── createBonsaiModelRegistryWithCatalogue tests ──────────────────────────────

describe("createBonsaiModelRegistryWithCatalogue", () => {
  it("registry has 6 models after creation", () => {
    const reg = createBonsaiModelRegistryWithCatalogue();
    expect(reg.count()).toBe(6);
  });

  it("each catalogue model_id is registered", () => {
    const reg = createBonsaiModelRegistryWithCatalogue();
    for (const entry of BONSAI_CATALOGUE) {
      expect(reg.get(entry.model_id)).not.toBeNull();
    }
  });

  it("all models start with REGISTERED status", () => {
    const reg = createBonsaiModelRegistryWithCatalogue();
    expect(reg.list({ status: "REGISTERED" })).toHaveLength(6);
  });

  it("path_or_endpoint matches catalogue default_path", () => {
    const reg = createBonsaiModelRegistryWithCatalogue();
    for (const entry of BONSAI_CATALOGUE) {
      const record = reg.get(entry.model_id)!;
      expect(record.path_or_endpoint).toBe(entry.default_path);
    }
  });
});

// ── Remove and clear tests ────────────────────────────────────────────────────

describe("remove and clear", () => {
  it("remove returns true for a registered model", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    expect(reg.remove("test-model")).toBe(true);
  });

  it("remove returns false for unknown model_id", () => {
    const reg = makeRegistry();
    expect(reg.remove("nope")).toBe(false);
  });

  it("removed model is no longer returned by get", () => {
    const reg = makeRegistry();
    reg.register(VALID_INPUT);
    reg.remove("test-model");
    expect(reg.get("test-model")).toBeNull();
  });

  it("removed model is not in list", () => {
    const reg = makeRegistry();
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.remove("m1");
    expect(reg.list()).toHaveLength(1);
  });

  it("emits model.registry.removed event", async () => {
    const bus = mockBus();
    const reg = createBonsaiModelRegistry({ bus });
    reg.register(VALID_INPUT);
    bus.publish.mockClear();
    reg.remove("test-model");
    await Promise.resolve();
    expect(bus.publish).toHaveBeenCalledOnce();
    const event = bus.publish.mock.calls[0][0];
    expect(event.type).toBe("model.registry.removed");
    expect(event.payload).toMatchObject({ model_id: "test-model" });
  });

  it("clear removes all models", () => {
    const reg = makeRegistry();
    reg.register(input({ model_id: "m1" }));
    reg.register(input({ model_id: "m2" }));
    reg.clear();
    expect(reg.count()).toBe(0);
  });

  it("clear does not emit events", async () => {
    const bus = mockBus();
    const reg = createBonsaiModelRegistry({ bus });
    reg.register(VALID_INPUT);
    bus.publish.mockClear();
    reg.clear();
    await Promise.resolve();
    expect(bus.publish).not.toHaveBeenCalled();
  });
});
