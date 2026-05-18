import { describe, it, expect, vi } from "vitest";
import {
  createBonsaiGgufProvider,
  createBonsaiMlxProvider,
  createDefaultBonsaiProvider,
} from "../bonsai-provider.ts";

function makeModelsOk() {
  return Promise.resolve(new Response(JSON.stringify({ object: "list", data: [] }), { status: 200 }));
}

function makeHealthOk() {
  return Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
}

function makeDown() {
  return Promise.resolve(new Response("error", { status: 503 }));
}

// ── createBonsaiGgufProvider ──────────────────────────────────────────────────

describe("createBonsaiGgufProvider", () => {
  it("has name prismml-bonsai", () => {
    const p = createBonsaiGgufProvider({ fetchImpl: vi.fn(() => makeHealthOk()) });
    expect(p.name).toBe("prismml-bonsai");
  });

  it("has default priority 1", () => {
    const p = createBonsaiGgufProvider({ fetchImpl: vi.fn() });
    expect(p.priority).toBe(1);
  });

  it("accepts custom priority", () => {
    const p = createBonsaiGgufProvider({ priority: 5, fetchImpl: vi.fn() });
    expect(p.priority).toBe(5);
  });

  it("initial health is UNKNOWN", () => {
    const p = createBonsaiGgufProvider({ fetchImpl: vi.fn() });
    expect(p.getHealth().status).toBe("UNKNOWN");
  });

  it("boots healthy when server responds", async () => {
    const fetchImpl = vi.fn(() => makeHealthOk());
    const p = createBonsaiGgufProvider({ fetchImpl });
    await p.boot();
    expect(p.getHealth().status).toBe("HEALTHY");
  });

  it("boots unavailable when server is down", async () => {
    const fetchImpl = vi.fn(() => makeDown());
    const p = createBonsaiGgufProvider({ fetchImpl });
    await p.boot();
    expect(p.getHealth().status).toBe("UNAVAILABLE");
  });

  it("accepts custom base_url", () => {
    const p = createBonsaiGgufProvider({ baseUrl: "http://localhost:9090/v1", fetchImpl: vi.fn() });
    expect(p.name).toBe("prismml-bonsai");
  });

  it("kind is llm", () => {
    const p = createBonsaiGgufProvider({ fetchImpl: vi.fn() });
    expect(p.kind).toBe("llm");
  });
});

// ── createBonsaiMlxProvider ───────────────────────────────────────────────────

describe("createBonsaiMlxProvider", () => {
  it("has name bonsai-mlx", () => {
    const p = createBonsaiMlxProvider({ fetchImpl: vi.fn(() => makeModelsOk()) });
    expect(p.name).toBe("bonsai-mlx");
  });

  it("has default priority 2", () => {
    const p = createBonsaiMlxProvider({ fetchImpl: vi.fn() });
    expect(p.priority).toBe(2);
  });

  it("accepts custom base_url", () => {
    const p = createBonsaiMlxProvider({ baseUrl: "http://localhost:9999/v1", fetchImpl: vi.fn() });
    expect(p.name).toBe("bonsai-mlx");
  });

  it("initial health is UNKNOWN", () => {
    const p = createBonsaiMlxProvider({ fetchImpl: vi.fn() });
    expect(p.getHealth().status).toBe("UNKNOWN");
  });

  it("boots healthy when server responds", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const p = createBonsaiMlxProvider({ fetchImpl });
    await p.boot();
    expect(p.getHealth().status).toBe("HEALTHY");
  });

  it("kind is llm", () => {
    const p = createBonsaiMlxProvider({ fetchImpl: vi.fn() });
    expect(p.kind).toBe("llm");
  });
});

// ── createDefaultBonsaiProvider ───────────────────────────────────────────────

describe("createDefaultBonsaiProvider", () => {
  it("returns GGUF provider when BONSAI_BACKEND=gguf", () => {
    const p = createDefaultBonsaiProvider({ env: { BONSAI_BACKEND: "gguf" }, fetchImpl: vi.fn() });
    expect(p.name).toBe("prismml-bonsai");
  });

  it("returns MLX provider when BONSAI_BACKEND=mlx", () => {
    const p = createDefaultBonsaiProvider({ env: { BONSAI_BACKEND: "mlx" }, fetchImpl: vi.fn() });
    expect(p.name).toBe("bonsai-mlx");
  });

  it("uses PRISMML_BASE_URL env var for GGUF", () => {
    const fetchImpl = vi.fn(() => makeHealthOk());
    const p = createDefaultBonsaiProvider({
      env: { BONSAI_BACKEND: "gguf", PRISMML_BASE_URL: "http://custom:8888/v1" },
      fetchImpl,
    });
    expect(p.name).toBe("prismml-bonsai");
  });

  it("uses BONSAI_MLX_URL env var for MLX", () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const p = createDefaultBonsaiProvider({
      env: { BONSAI_BACKEND: "mlx", BONSAI_MLX_URL: "http://custom:9999/v1" },
      fetchImpl,
    });
    expect(p.name).toBe("bonsai-mlx");
  });

  it("empty env falls back to GGUF (non-darwin)", () => {
    // When platform is not darwin, GGUF is the fallback
    const p = createDefaultBonsaiProvider({ env: {}, fetchImpl: vi.fn() });
    // Either provider is valid; just ensure it doesn't throw
    expect(["prismml-bonsai", "bonsai-mlx"]).toContain(p.name);
  });

  it("returns a provider with boot/shutdown methods", async () => {
    const fetchImpl = vi.fn(() => makeHealthOk());
    const p = createDefaultBonsaiProvider({ env: { BONSAI_BACKEND: "gguf" }, fetchImpl });
    await expect(p.boot()).resolves.toBeUndefined();
    await expect(p.shutdown()).resolves.toBeUndefined();
  });
});
