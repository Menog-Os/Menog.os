import { describe, it, expect, vi, beforeEach } from "vitest";
import { createLocalOpenAiAdapter, LOCAL_OPENAI_ADAPTER_DEFAULTS } from "../local-openai.ts";
import { AiProviderError } from "../../index.ts";

// ── Fetch mock helpers ────────────────────────────────────────────────────────

function makeModelsOk() {
  return Promise.resolve(new Response(JSON.stringify({ object: "list", data: [] }), { status: 200 }));
}

function makeModelsErr(status: number) {
  return Promise.resolve(new Response("error", { status }));
}

function makeCompletionOk(content = "Hello", model = "test-model") {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        id: "cmpl-1",
        model,
        choices: [{ message: { content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }),
      { status: 200 },
    ),
  );
}

function makeCompletionErr(status: number, body = "error") {
  return Promise.resolve(new Response(body, { status }));
}

const validConfig = {
  provider_id: "test-local",
  base_url: "http://localhost:11434/v1",
  model_id: "llama3",
  timeout_ms: 10_000,
  max_context_tokens: 4_096,
};

// ── Defaults ──────────────────────────────────────────────────────────────────

describe("LOCAL_OPENAI_ADAPTER_DEFAULTS", () => {
  it("has correct base_url", () => {
    expect(LOCAL_OPENAI_ADAPTER_DEFAULTS.base_url).toBe("http://localhost:11434/v1");
  });

  it("has 60s timeout", () => {
    expect(LOCAL_OPENAI_ADAPTER_DEFAULTS.timeout_ms).toBe(60_000);
  });

  it("has 4096 max_context_tokens", () => {
    expect(LOCAL_OPENAI_ADAPTER_DEFAULTS.max_context_tokens).toBe(4_096);
  });
});

// ── Config validation ─────────────────────────────────────────────────────────

describe("createLocalOpenAiAdapter — config validation", () => {
  it("throws on empty provider_id", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, provider_id: "" } }),
    ).toThrow("provider_id");
  });

  it("throws on provider_id with whitespace", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, provider_id: "my provider" } }),
    ).toThrow("provider_id");
  });

  it("throws on invalid base_url (no http)", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, base_url: "ftp://localhost/v1" } }),
    ).toThrow("base_url");
  });

  it("throws on empty model_id", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, model_id: "" } }),
    ).toThrow("model_id");
  });

  it("throws on timeout_ms below 1000", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, timeout_ms: 500 } }),
    ).toThrow("timeout_ms");
  });

  it("throws on timeout_ms above 600000", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, timeout_ms: 700_000 } }),
    ).toThrow("timeout_ms");
  });

  it("throws on max_context_tokens below 512", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, max_context_tokens: 256 } }),
    ).toThrow("max_context_tokens");
  });

  it("accepts valid config with https base_url", () => {
    expect(() =>
      createLocalOpenAiAdapter({ config: { ...validConfig, base_url: "https://localhost:11434/v1" } }),
    ).not.toThrow();
  });
});

// ── Provider properties ───────────────────────────────────────────────────────

describe("createLocalOpenAiAdapter — properties", () => {
  it("name matches provider_id", () => {
    const adapter = createLocalOpenAiAdapter({ config: validConfig });
    expect(adapter.name).toBe("test-local");
  });

  it("kind is llm", () => {
    const adapter = createLocalOpenAiAdapter({ config: validConfig });
    expect(adapter.kind).toBe("llm");
  });

  it("default priority is 10", () => {
    const adapter = createLocalOpenAiAdapter({ config: validConfig });
    expect(adapter.priority).toBe(10);
  });

  it("custom priority is applied", () => {
    const adapter = createLocalOpenAiAdapter({ config: validConfig, priority: 5 });
    expect(adapter.priority).toBe(5);
  });

  it("initial health status is UNKNOWN", () => {
    const adapter = createLocalOpenAiAdapter({ config: validConfig });
    expect(adapter.getHealth().status).toBe("UNKNOWN");
  });
});

// ── boot ──────────────────────────────────────────────────────────────────────

describe("createLocalOpenAiAdapter — boot", () => {
  it("sets status HEALTHY when /models returns 200", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.boot();
    expect(adapter.getHealth().status).toBe("HEALTHY");
  });

  it("sets status UNAVAILABLE when /models returns non-200", async () => {
    const fetchImpl = vi.fn(() => makeModelsErr(503));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.boot();
    expect(adapter.getHealth().status).toBe("UNAVAILABLE");
  });

  it("boot is idempotent", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.boot();
    await adapter.boot();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

// ── isAvailable ───────────────────────────────────────────────────────────────

describe("createLocalOpenAiAdapter — isAvailable", () => {
  it("returns true when server is up", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    expect(await adapter.isAvailable()).toBe(true);
  });

  it("returns false when server is down", async () => {
    const fetchImpl = vi.fn(() => makeModelsErr(503));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it("caches result for 10 seconds", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.isAvailable();
    await adapter.isAvailable();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("emits ai.inference.health.checked event", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl, bus });
    await adapter.isAvailable();
    expect(published.some((e: any) => e.type === "ai.inference.health.checked")).toBe(true);
  });
});

// ── shutdown ──────────────────────────────────────────────────────────────────

describe("createLocalOpenAiAdapter — shutdown", () => {
  it("resets health to UNKNOWN", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.boot();
    await adapter.shutdown();
    expect(adapter.getHealth().status).toBe("UNKNOWN");
  });

  it("clears health cache so next isAvailable probes again", async () => {
    const fetchImpl = vi.fn(() => makeModelsOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.isAvailable();
    await adapter.shutdown();
    await adapter.isAvailable();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

// ── complete ──────────────────────────────────────────────────────────────────

describe("createLocalOpenAiAdapter — complete", () => {
  it("returns parsed completion response", async () => {
    const fetchImpl = vi.fn(() => makeCompletionOk("Hello world"));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    const res = await adapter.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(res.content).toBe("Hello world");
    expect(res.provider).toBe("test-local");
    expect(res.usage.totalTokens).toBe(30);
    expect(res.finishReason).toBe("stop");
  });

  it("sends correct POST to chat/completions", async () => {
    const fetchImpl = vi.fn(() => makeCompletionOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.complete({ model: "llama3", messages: [{ role: "user", content: "hi" }] });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("llama3");
    expect(body.stream).toBe(false);
  });

  it("uses model_id as default when model not specified", async () => {
    const fetchImpl = vi.fn(() => makeCompletionOk("resp", "llama3"));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await adapter.complete({ messages: [{ role: "user", content: "hi" }] });
    const body = JSON.parse((fetchImpl.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.model).toBe("llama3");
  });

  it("includes Authorization header when api_key is set", async () => {
    const fetchImpl = vi.fn(() => makeCompletionOk());
    const adapter = createLocalOpenAiAdapter({ config: { ...validConfig, api_key: "sk-test" }, fetchImpl });
    await adapter.complete({ messages: [{ role: "user", content: "hi" }] });
    const headers = (fetchImpl.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer sk-test");
  });

  it("throws INVALID_REQUEST when prompt exceeds max_context_tokens", async () => {
    const fetchImpl = vi.fn();
    const adapter = createLocalOpenAiAdapter({ config: { ...validConfig, max_context_tokens: 512 }, fetchImpl });
    const longMsg = "x".repeat(2000);
    await expect(
      adapter.complete({ messages: [{ role: "user", content: longMsg }] }),
    ).rejects.toThrow(AiProviderError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("emits ai.inference.started event", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const fetchImpl = vi.fn(() => makeCompletionOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl, bus });
    await adapter.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(published.some((e: any) => e.type === "ai.inference.started")).toBe(true);
  });

  it("emits ai.inference.completed event on success", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const fetchImpl = vi.fn(() => makeCompletionOk());
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl, bus });
    await adapter.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(published.some((e: any) => e.type === "ai.inference.completed")).toBe(true);
  });

  it("emits ai.inference.failed on HTTP error", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const fetchImpl = vi.fn(() => makeCompletionErr(500));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl, bus });
    await adapter.complete({ messages: [{ role: "user", content: "hi" }] }).catch(() => {});
    expect(published.some((e: any) => e.type === "ai.inference.failed")).toBe(true);
  });

  it("throws COMPLETION_FAILED on 500", async () => {
    const fetchImpl = vi.fn(() => makeCompletionErr(500, "Internal error"));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await expect(
      adapter.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toMatchObject({ code: "COMPLETION_FAILED" });
  });

  it("throws INVALID_REQUEST on 400", async () => {
    const fetchImpl = vi.fn(() => makeCompletionErr(400, "bad input"));
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await expect(
      adapter.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("throws COMPLETION_FAILED when choices is empty", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ id: "x", choices: [] }), { status: 200 })),
    );
    const adapter = createLocalOpenAiAdapter({ config: validConfig, fetchImpl });
    await expect(
      adapter.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toMatchObject({ code: "COMPLETION_FAILED" });
  });

  it("handles base_url with trailing slash", async () => {
    const fetchImpl = vi.fn(() => makeCompletionOk());
    const adapter = createLocalOpenAiAdapter({
      config: { ...validConfig, base_url: "http://localhost:11434/v1/" },
      fetchImpl,
    });
    await adapter.complete({ messages: [{ role: "user", content: "hi" }] });
    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
  });
});
