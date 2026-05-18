import { vi, describe, it, expect, beforeEach } from "vitest";
import { createPrismMlAdapter, PRISMML_ADAPTER_DEFAULTS } from "../prismml.ts";
import type { PrismMlAdapterConfig } from "../prismml.ts";
import { AiProviderError } from "../../index.ts";
import type { CompletionRequest } from "../../index.ts";

// ── Mock helpers ──────────────────────────────────────────────────────────────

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
    Object.assign(new Error("ECONNREFUSED connect ECONNREFUSED 127.0.0.1:8080"), {
      code: "ECONNREFUSED",
    }),
  );
}

function timeoutFetch(): typeof fetch {
  return vi.fn().mockRejectedValue(
    Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
  );
}

function mockTextFetch(status: number, text: string): typeof fetch {
  return vi.fn().mockResolvedValue(
    new Response(text, {
      status,
      headers: { "Content-Type": "text/plain" },
    }),
  );
}

// ── Test fixtures ─────────────────────────────────────────────────────────────

const BASE_CONFIG: PrismMlAdapterConfig = {
  provider_id: "prismml-local",
  base_url: "http://localhost:8080/v1",
  model_id: "llama3-8b-q4_k_m",
  model_format: "gguf",
  runtime_type: "prismml",
  timeout_ms: 60_000,
  max_context_tokens: 4_096,
};

const HEALTH_OK = { status: "ok" };
const HEALTH_LOADING = { status: "loading model" };
const HEALTH_ERROR = { status: "error" };

const MODELS_RESPONSE = {
  object: "list",
  data: [
    {
      id: "llama3-8b-q4_k_m",
      object: "model",
      created: 1_717_200_000,
      owned_by: "llamacpp",
    },
  ],
};

const COMPLETION_RESPONSE = {
  id: "chatcmpl-abc123",
  object: "chat.completion",
  created: 1_717_200_000,
  model: "llama3-8b-q4_k_m",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "The answer is 4." },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
};

const BASIC_REQUEST: CompletionRequest = {
  messages: [{ role: "user", content: "What is 2+2?" }],
};

// ── 1. Config validation ──────────────────────────────────────────────────────

describe("config validation", () => {
  it("accepts a fully valid config", () => {
    expect(() => createPrismMlAdapter({ config: BASE_CONFIG })).not.toThrow();
  });

  it("rejects empty provider_id", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, provider_id: "" } }),
    ).toThrow(AiProviderError);
    try {
      createPrismMlAdapter({ config: { ...BASE_CONFIG, provider_id: "" } });
    } catch (e) {
      expect((e as AiProviderError).code).toBe("INVALID_REQUEST");
    }
  });

  it("rejects provider_id with whitespace", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, provider_id: "a b" } }),
    ).toThrow(AiProviderError);
  });

  it("rejects base_url without /v1 suffix", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, base_url: "http://localhost:8080" } }),
    ).toThrow(AiProviderError);
  });

  it("rejects non-http base_url", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, base_url: "ftp://localhost/v1" } }),
    ).toThrow(AiProviderError);
  });

  it("rejects empty model_id", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, model_id: "" } }),
    ).toThrow(AiProviderError);
  });

  it("rejects invalid model_format", () => {
    expect(() =>
      createPrismMlAdapter({
        config: { ...BASE_CONFIG, model_format: "bin" as unknown as "gguf" },
      }),
    ).toThrow(AiProviderError);
  });

  it("rejects timeout_ms below 1000", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, timeout_ms: 500 } }),
    ).toThrow(AiProviderError);
  });

  it("rejects timeout_ms above 600000", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, timeout_ms: 700_000 } }),
    ).toThrow(AiProviderError);
  });

  it("rejects max_context_tokens below 512", () => {
    expect(() =>
      createPrismMlAdapter({ config: { ...BASE_CONFIG, max_context_tokens: 256 } }),
    ).toThrow(AiProviderError);
  });

  it("exposes config via getConfig()", () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG });
    expect(adapter.getConfig()).toEqual(BASE_CONFIG);
  });

  it("exposes provider_id as name", () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG });
    expect(adapter.name).toBe("prismml-local");
  });

  it("defaults priority to 1", () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG });
    expect(adapter.priority).toBe(1);
  });

  it("respects custom priority", () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, priority: 5 });
    expect(adapter.priority).toBe(5);
  });

  it("PRISMML_ADAPTER_DEFAULTS has expected values", () => {
    expect(PRISMML_ADAPTER_DEFAULTS.base_url).toBe("http://localhost:8080/v1");
    expect(PRISMML_ADAPTER_DEFAULTS.timeout_ms).toBe(60_000);
    expect(PRISMML_ADAPTER_DEFAULTS.max_context_tokens).toBe(4_096);
    expect(PRISMML_ADAPTER_DEFAULTS.model_format).toBe("gguf");
    expect(PRISMML_ADAPTER_DEFAULTS.runtime_type).toBe("prismml");
  });
});

// ── 2. isAvailable ────────────────────────────────────────────────────────────

describe("isAvailable", () => {
  it("returns true when server responds { status: 'ok' }", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, HEALTH_OK),
    });
    expect(await adapter.isAvailable()).toBe(true);
  });

  it("returns false when status is 'loading model'", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, HEALTH_LOADING),
    });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it("returns false when status is 'error'", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, HEALTH_ERROR),
    });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it("returns false on HTTP 503", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(503, {}),
    });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it("returns false on ECONNREFUSED", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: networkErrorFetch(),
    });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it("returns false on timeout", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: timeoutFetch(),
    });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it("never throws on any failure", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: networkErrorFetch(),
    });
    await expect(adapter.isAvailable()).resolves.toBe(false);
  });

  it("emits ai.inference.health.checked with available:true on ok response", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: mockFetch(200, HEALTH_OK),
    });
    await adapter.isAvailable();
    expect(bus.publish).toHaveBeenCalledOnce();
    const event = (published[0] as { type: string; payload: { available: boolean } });
    expect(event.type).toBe("ai.inference.health.checked");
    expect(event.payload.available).toBe(true);
  });

  it("emits ai.inference.health.checked with available:false on network error", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: networkErrorFetch(),
    });
    await adapter.isAvailable();
    const event = (published[0] as { payload: { available: boolean } });
    expect(event.payload.available).toBe(false);
  });

  it("uses health cache for subsequent calls within TTL", async () => {
    const fetchFn = mockFetch(200, HEALTH_OK);
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
    await adapter.isAvailable();
    await adapter.isAvailable();
    await adapter.isAvailable();
    // fetch should only be called once; subsequent calls hit cache
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("probes server root /health not /v1/health", async () => {
    const fetchFn = mockFetch(200, HEALTH_OK);
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
    await adapter.isAvailable();
    const calledUrl = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(calledUrl).toBe("http://localhost:8080/health");
    expect(calledUrl).not.toContain("/v1/");
  });
});

// ── 3. getHealth ──────────────────────────────────────────────────────────────

describe("getHealth", () => {
  it("returns UNKNOWN before any probe", () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG });
    expect(adapter.getHealth().status).toBe("UNKNOWN");
  });

  it("returns HEALTHY after successful isAvailable", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, HEALTH_OK),
    });
    await adapter.isAvailable();
    expect(adapter.getHealth().status).toBe("HEALTHY");
    expect(typeof adapter.getHealth().latencyMs).toBe("number");
  });

  it("returns UNAVAILABLE after failed probe", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: networkErrorFetch(),
    });
    await adapter.isAvailable();
    expect(adapter.getHealth().status).toBe("UNAVAILABLE");
  });

  it("is synchronous and never returns a Promise", () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG });
    const result = adapter.getHealth();
    expect(result).not.toBeInstanceOf(Promise);
    expect(typeof result.status).toBe("string");
  });
});

// ── 4. boot ───────────────────────────────────────────────────────────────────

describe("boot", () => {
  it("resolves even when server unreachable", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: networkErrorFetch(),
    });
    await expect(adapter.boot()).resolves.toBeUndefined();
  });

  it("calls /health then /v1/models on success", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(HEALTH_OK), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(MODELS_RESPONSE), { status: 200 }));
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
    await adapter.boot();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect((fetchFn.mock.calls[0]?.[0] as string)).toBe("http://localhost:8080/health");
    expect((fetchFn.mock.calls[1]?.[0] as string)).toBe("http://localhost:8080/v1/models");
  });

  it("sets metadata after successful boot", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(HEALTH_OK), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(MODELS_RESPONSE), { status: 200 }));
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
    await adapter.boot();
    expect(adapter.getModelMetadata()).not.toBeNull();
    expect(adapter.getModelMetadata()!.modelId).toBe("llama3-8b-q4_k_m");
  });

  it("metadata is null after failed boot", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: networkErrorFetch(),
    });
    await adapter.boot();
    expect(adapter.getModelMetadata()).toBeNull();
  });

  it("emits ai.inference.model.listed on success", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(HEALTH_OK), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(MODELS_RESPONSE), { status: 200 }));
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, bus, fetchImpl: fetchFn });
    await adapter.boot();
    const types = (published as Array<{ type: string }>).map((e) => e.type);
    expect(types).toContain("ai.inference.model.listed");
  });

  it("emits ai.inference.health.checked on failure", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: networkErrorFetch(),
    });
    await adapter.boot();
    const types = (published as Array<{ type: string }>).map((e) => e.type);
    expect(types).toContain("ai.inference.health.checked");
  });

  it("subsequent boot() is a no-op — fetch not called again", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(HEALTH_OK), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(MODELS_RESPONSE), { status: 200 }));
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
    await adapter.boot();
    const callCount = fetchFn.mock.calls.length;
    await adapter.boot();
    expect(fetchFn.mock.calls.length).toBe(callCount);
  });
});

// ── 5. complete — happy path ───────────────────────────────────────────────────

describe("complete — happy path", () => {
  function makeAdapter(fetchFn = mockFetch(200, COMPLETION_RESPONSE)) {
    return createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
  }

  it("returns a CompletionResponse with content", async () => {
    const adapter = makeAdapter();
    const res = await adapter.complete(BASIC_REQUEST);
    expect(res.content).toBe("The answer is 4.");
    expect(res.provider).toBe("prismml-local");
  });

  it("uses config.model_id when request.model is empty", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete({ ...BASIC_REQUEST, model: "" });
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as { model: string };
    expect(body.model).toBe("llama3-8b-q4_k_m");
  });

  it("uses config.model_id when request.model is 'default'", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete({ ...BASIC_REQUEST, model: "default" });
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as { model: string };
    expect(body.model).toBe("llama3-8b-q4_k_m");
  });

  it("uses request.model when explicitly set", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete({ ...BASIC_REQUEST, model: "custom-model" });
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as { model: string };
    expect(body.model).toBe("custom-model");
  });

  it("maps finish_reason 'stop' correctly", async () => {
    const adapter = makeAdapter();
    const res = await adapter.complete(BASIC_REQUEST);
    expect(res.finishReason).toBe("stop");
  });

  it("maps finish_reason 'length' correctly", async () => {
    const resp = { ...COMPLETION_RESPONSE, choices: [{ ...COMPLETION_RESPONSE.choices[0]!, finish_reason: "length" }] };
    const adapter = makeAdapter(mockFetch(200, resp));
    const res = await adapter.complete(BASIC_REQUEST);
    expect(res.finishReason).toBe("length");
  });

  it("maps unknown finish_reason to 'error'", async () => {
    const resp = { ...COMPLETION_RESPONSE, choices: [{ ...COMPLETION_RESPONSE.choices[0]!, finish_reason: "content_filter" }] };
    const adapter = makeAdapter(mockFetch(200, resp));
    const res = await adapter.complete(BASIC_REQUEST);
    expect(res.finishReason).toBe("error");
  });

  it("sets default temperature 0.7 in body", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete(BASIC_REQUEST);
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as { temperature: number };
    expect(body.temperature).toBe(0.7);
  });

  it("omits max_tokens from body when not set", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete(BASIC_REQUEST);
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as Record<string, unknown>;
    expect("max_tokens" in body).toBe(false);
  });

  it("includes max_tokens when set", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete({ ...BASIC_REQUEST, maxTokens: 512 });
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as { max_tokens: number };
    expect(body.max_tokens).toBe(512);
  });

  it("always sends stream:false", async () => {
    const fetchFn = mockFetch(200, COMPLETION_RESPONSE);
    const adapter = makeAdapter(fetchFn);
    await adapter.complete(BASIC_REQUEST);
    const body = JSON.parse((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body as string) as { stream: boolean };
    expect(body.stream).toBe(false);
  });

  it("durationMs is a non-negative number", async () => {
    const adapter = makeAdapter();
    const res = await adapter.complete(BASIC_REQUEST);
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("maps usage fields correctly", async () => {
    const adapter = makeAdapter();
    const res = await adapter.complete(BASIC_REQUEST);
    expect(res.usage.promptTokens).toBe(12);
    expect(res.usage.completionTokens).toBe(6);
    expect(res.usage.totalTokens).toBe(18);
  });
});

// ── 6. complete — events ───────────────────────────────────────────────────────

describe("complete — event emission", () => {
  it("emits ai.inference.started before HTTP call resolves", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: mockFetch(200, COMPLETION_RESPONSE),
    });
    await adapter.complete(BASIC_REQUEST);
    const startedEvent = (published as Array<{ type: string }>).find((e) => e.type === "ai.inference.started");
    expect(startedEvent).toBeDefined();
  });

  it("emits ai.inference.completed on success", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: mockFetch(200, COMPLETION_RESPONSE),
    });
    await adapter.complete(BASIC_REQUEST);
    const completedEvent = (published as Array<{ type: string; payload: Record<string, unknown> }>).find((e) => e.type === "ai.inference.completed");
    expect(completedEvent).toBeDefined();
    expect(completedEvent!.payload.tokensPerSecond).toBeDefined();
  });

  it("emits ai.inference.failed on error", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: networkErrorFetch(),
    });
    try { await adapter.complete(BASIC_REQUEST); } catch { /* expected */ }
    const failedEvent = (published as Array<{ type: string }>).find((e) => e.type === "ai.inference.failed");
    expect(failedEvent).toBeDefined();
  });

  it("forwards correlationId to both started and completed events", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: mockFetch(200, COMPLETION_RESPONSE),
    });
    await adapter.complete({ ...BASIC_REQUEST, correlationId: "test-corr-id" });
    const events = published as Array<{ payload: { correlationId: string | null } }>;
    for (const e of events) {
      expect(e.payload.correlationId).toBe("test-corr-id");
    }
  });
});

// ── 7. complete — error handling ──────────────────────────────────────────────

describe("complete — error handling", () => {
  it("throws PROVIDER_UNAVAILABLE on timeout", async () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: timeoutFetch() });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("throws PROVIDER_UNAVAILABLE on ECONNREFUSED", async () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: networkErrorFetch() });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err.code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("throws INVALID_REQUEST on HTTP 400", async () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: mockTextFetch(400, "bad input") });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err.code).toBe("INVALID_REQUEST");
    expect(err.message).toMatch(/bad request/i);
  });

  it("throws COMPLETION_FAILED on HTTP 500", async () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: mockTextFetch(500, "internal error") });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err.code).toBe("COMPLETION_FAILED");
    expect(err.message).toMatch(/server error 500/i);
  });

  it("throws INVALID_REQUEST on HTTP 422", async () => {
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: mockTextFetch(422, "unprocessable") });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err.code).toBe("INVALID_REQUEST");
    expect(err.message).toMatch(/unprocessable/i);
  });

  it("throws COMPLETION_FAILED on invalid JSON response", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response("not json at all {{{", { status: 200 }),
    );
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: fetchFn });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err.code).toBe("COMPLETION_FAILED");
    expect(err.message).toMatch(/invalid json/i);
  });

  it("throws COMPLETION_FAILED when choices is empty", async () => {
    const resp = { ...COMPLETION_RESPONSE, choices: [] };
    const adapter = createPrismMlAdapter({ config: BASE_CONFIG, fetchImpl: mockFetch(200, resp) });
    const err = await adapter.complete(BASIC_REQUEST).catch((e) => e as AiProviderError);
    expect(err.code).toBe("COMPLETION_FAILED");
    expect(err.message).toMatch(/empty choices/i);
  });

  it("throws INVALID_REQUEST when estimated prompt exceeds max_context_tokens", async () => {
    const shortContextConfig = { ...BASE_CONFIG, max_context_tokens: 512 };
    const adapter = createPrismMlAdapter({
      config: shortContextConfig,
      fetchImpl: mockFetch(200, COMPLETION_RESPONSE),
    });
    // 512 max_context_tokens * 3.5 = 1792 chars threshold
    const bigContent = "x".repeat(1800);
    const err = await adapter
      .complete({ messages: [{ role: "user", content: bigContent }] })
      .catch((e) => e as AiProviderError);
    expect(err.code).toBe("INVALID_REQUEST");
    expect(err.message).toMatch(/max_context_tokens/);
  });

  it("emits ai.inference.failed on every error path", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: mockFetch(500, { error: "boom" }),
    });
    try { await adapter.complete(BASIC_REQUEST); } catch { /* expected */ }
    const events = published as Array<{ type: string }>;
    expect(events.some((e) => e.type === "ai.inference.failed")).toBe(true);
  });
});

// ── 8. listServerModels ───────────────────────────────────────────────────────

describe("listServerModels", () => {
  it("returns models array on 200 response", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, MODELS_RESPONSE),
    });
    const models = await adapter.listServerModels();
    expect(models).toHaveLength(1);
    expect(models[0]!.id).toBe("llama3-8b-q4_k_m");
  });

  it("maps owned_by to ownedBy (camelCase)", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, MODELS_RESPONSE),
    });
    const models = await adapter.listServerModels();
    expect(models[0]!.ownedBy).toBe("llamacpp");
    expect((models[0] as Record<string, unknown>)["owned_by"]).toBeUndefined();
  });

  it("throws PROVIDER_UNAVAILABLE on network error", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: networkErrorFetch(),
    });
    const err = await adapter.listServerModels().catch((e) => e as AiProviderError);
    expect(err.code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("emits ai.inference.model.listed on success", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn(async (e) => { published.push(e); }), subscribe: vi.fn(), subscribeAll: vi.fn(), getRecentEvents: vi.fn(), clear: vi.fn() };
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      bus,
      fetchImpl: mockFetch(200, MODELS_RESPONSE),
    });
    await adapter.listServerModels();
    const events = published as Array<{ type: string }>;
    expect(events.some((e) => e.type === "ai.inference.model.listed")).toBe(true);
  });
});

// ── 9. streaming placeholder ──────────────────────────────────────────────────

describe("streaming placeholder", () => {
  it("throws NOT_IMPLEMENTED when stream:true is passed", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, COMPLETION_RESPONSE),
    });
    const req = { ...BASIC_REQUEST } as Record<string, unknown>;
    req["stream"] = true;
    const err = await adapter
      .complete(req as CompletionRequest)
      .catch((e) => e as AiProviderError);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.code).toBe("NOT_IMPLEMENTED");
  });

  it("error message mentions Phase 1.2", async () => {
    const adapter = createPrismMlAdapter({
      config: BASE_CONFIG,
      fetchImpl: mockFetch(200, COMPLETION_RESPONSE),
    });
    const req = { ...BASIC_REQUEST } as Record<string, unknown>;
    req["stream"] = true;
    const err = await adapter
      .complete(req as CompletionRequest)
      .catch((e) => e as AiProviderError);
    expect(err.message).toContain("Phase 1.2");
  });
});
