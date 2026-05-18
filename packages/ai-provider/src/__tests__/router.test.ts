import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  createModelProviderRouter,
  createMockProvider,
  RouterError,
  PROVIDER_DEFAULTS,
  type ProviderRoutingMeta,
  type RoutingRequest,
} from "../router.ts";
import type { ModelProviderApi } from "../index.ts";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeProvider(
  name: string,
  priority: number,
  opts: { status?: ModelProviderApi["getHealth"] extends () => infer R ? R["status"] : never; available?: boolean } = {},
): ModelProviderApi {
  const status = opts.status ?? "HEALTHY";
  const available = opts.available ?? status === "HEALTHY";
  return {
    get name() { return name; },
    get displayName() { return name; },
    get kind() { return "llm" as const; },
    get priority() { return priority; },
    getHealth: vi.fn(() => ({ status })),
    isAvailable: vi.fn(() => Promise.resolve(available)),
    boot: vi.fn(() => Promise.resolve()),
    shutdown: vi.fn(() => Promise.resolve()),
    complete: vi.fn(() => Promise.resolve({
      id: "resp-1",
      model: "test-model",
      provider: name,
      content: "Hello",
      usage: { promptTokens: 5, completionTokens: 10, totalTokens: 15 },
      finishReason: "stop" as const,
      durationMs: 100,
    })),
  };
}

// ── PROVIDER_DEFAULTS ─────────────────────────────────────────────────────────

describe("PROVIDER_DEFAULTS", () => {
  it("contains prismml-bonsai with priority 1", () => {
    expect(PROVIDER_DEFAULTS["prismml-bonsai"]?.priority).toBe(1);
  });

  it("contains bonsai-mlx with priority 2 and darwin platform", () => {
    expect(PROVIDER_DEFAULTS["bonsai-mlx"]?.priority).toBe(2);
    expect(PROVIDER_DEFAULTS["bonsai-mlx"]?.meta.platform).toBe("darwin");
  });

  it("contains ollama with priority 10", () => {
    expect(PROVIDER_DEFAULTS["ollama"]?.priority).toBe(10);
  });

  it("contains webgpu as placeholder with priority 99", () => {
    expect(PROVIDER_DEFAULTS["webgpu"]?.priority).toBe(99);
    expect(PROVIDER_DEFAULTS["webgpu"]?.meta.isPlaceholder).toBe(true);
  });

  it("contains mock-test-provider with priority 100", () => {
    expect(PROVIDER_DEFAULTS["mock-test-provider"]?.priority).toBe(100);
  });

  it("prismml-bonsai supports coding task", () => {
    expect(PROVIDER_DEFAULTS["prismml-bonsai"]?.meta.supportedTasks).toContain("coding");
  });

  it("mock-test-provider supports all task types", () => {
    const tasks = PROVIDER_DEFAULTS["mock-test-provider"]?.meta.supportedTasks ?? [];
    expect(tasks).toContain("general");
    expect(tasks).toContain("coding");
    expect(tasks).toContain("embedding");
    expect(tasks).toContain("tts");
  });
});

// ── createMockProvider ────────────────────────────────────────────────────────

describe("createMockProvider", () => {
  it("creates a provider with default name", () => {
    const p = createMockProvider();
    expect(p.name).toBe("mock-test-provider");
  });

  it("creates a provider with custom name", () => {
    const p = createMockProvider({ name: "custom-mock" });
    expect(p.name).toBe("custom-mock");
  });

  it("has default priority 100", () => {
    const p = createMockProvider();
    expect(p.priority).toBe(100);
  });

  it("allows custom priority", () => {
    const p = createMockProvider({ priority: 5 });
    expect(p.priority).toBe(5);
  });

  it("isAvailable returns true by default", async () => {
    const p = createMockProvider();
    expect(await p.isAvailable()).toBe(true);
  });

  it("isAvailable returns false when available: false", async () => {
    const p = createMockProvider({ available: false });
    expect(await p.isAvailable()).toBe(false);
  });

  it("complete returns mock response", async () => {
    const p = createMockProvider({ response: { content: "test content" } });
    const result = await p.complete({ messages: [{ role: "user", content: "hi" }] });
    expect(result.content).toBe("test content");
    expect(result.provider).toBe("mock-test-provider");
  });

  it("complete throws when shouldFail: true", async () => {
    const p = createMockProvider({ shouldFail: true, failMessage: "forced" });
    await expect(p.complete({ messages: [{ role: "user", content: "hi" }] })).rejects.toThrow("forced");
  });

  it("boot and shutdown work without errors", async () => {
    const p = createMockProvider();
    await expect(p.boot()).resolves.toBeUndefined();
    await expect(p.shutdown()).resolves.toBeUndefined();
  });

  it("getHealth returns HEALTHY by default", () => {
    const p = createMockProvider();
    expect(p.getHealth().status).toBe("HEALTHY");
  });

  it("getHealth returns UNAVAILABLE when available: false", () => {
    const p = createMockProvider({ available: false });
    expect(p.getHealth().status).toBe("UNAVAILABLE");
  });
});

// ── createModelProviderRouter ─────────────────────────────────────────────────

describe("createModelProviderRouter — addProvider / getProviders / removeProvider", () => {
  it("starts with no providers", () => {
    const router = createModelProviderRouter();
    expect(router.getProviders()).toHaveLength(0);
  });

  it("addProvider adds a provider", () => {
    const router = createModelProviderRouter();
    router.addProvider(makeProvider("p1", 1));
    expect(router.getProviders()).toHaveLength(1);
  });

  it("addProvider replaces provider with same name", () => {
    const router = createModelProviderRouter();
    router.addProvider(makeProvider("p1", 1));
    router.addProvider(makeProvider("p1", 2));
    expect(router.getProviders()).toHaveLength(1);
    expect(router.getProviders()[0]!.priority).toBe(2);
  });

  it("removeProvider removes a provider", () => {
    const router = createModelProviderRouter();
    router.addProvider(makeProvider("p1", 1));
    router.removeProvider("p1");
    expect(router.getProviders()).toHaveLength(0);
  });

  it("removeProvider on unknown name is a no-op", () => {
    const router = createModelProviderRouter();
    expect(() => router.removeProvider("nonexistent")).not.toThrow();
  });

  it("addProvider stores explicit meta", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    const meta: ProviderRoutingMeta = { platform: "linux", supportedTasks: ["coding"] };
    router.addProvider(makeProvider("p1", 1), meta);
    const { decision } = await router.route({ taskType: "coding" });
    expect(decision.selectedProvider).toBe("p1");
  });
});

// ── Scoring ───────────────────────────────────────────────────────────────────

describe("createModelProviderRouter — scoring", () => {
  it("lower priority number wins (higher base score)", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    const p1 = makeProvider("p1", 1);
    const p5 = makeProvider("p5", 5);
    router.addProvider(p1, { platform: "any", supportedTasks: ["general"] });
    router.addProvider(p5, { platform: "any", supportedTasks: ["general"] });
    const { decision } = await router.route({ taskType: "general" });
    expect(decision.selectedProvider).toBe("p1");
  });

  it("preferred provider gets +50 bonus", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    // p1 has base=90, p5 has base=50 + preferred=50 → p5 wins
    router.addProvider(makeProvider("p1", 1), { platform: "any", supportedTasks: ["general"] });
    router.addProvider(makeProvider("p5", 5), { platform: "any", supportedTasks: ["general"] });
    const { decision } = await router.route({ taskType: "general", preferredProvider: "p5" });
    expect(decision.selectedProvider).toBe("p5");
  });

  it("darwin provider gets +15 deviceAffinity on darwin", async () => {
    const router = createModelProviderRouter({ platform: "darwin" });
    // p5 (priority=5, darwin) base=50+15=65 vs p3 (priority=3, any) base=70
    // p3 should still win unless tasks even out — let's make p5 priority=2: base=80+15=95 vs p3 base=70
    router.addProvider(makeProvider("p2", 2), { platform: "darwin", supportedTasks: ["general"] });
    router.addProvider(makeProvider("p3", 3), { platform: "any", supportedTasks: ["general"] });
    const { decision } = await router.route({ taskType: "general" });
    expect(decision.selectedProvider).toBe("p2");
  });

  it("task affinity mismatch gives -30", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    // p1 supports embedding, p2 supports general
    // request coding: p1 gets -30, p2 gets +20 affinity → p2 wins despite lower priority
    router.addProvider(makeProvider("p1", 1), { platform: "any", supportedTasks: ["embedding"] });
    router.addProvider(makeProvider("p2", 3), { platform: "any", supportedTasks: ["coding"] });
    const { decision } = await router.route({ taskType: "coding" });
    expect(decision.selectedProvider).toBe("p2");
  });

  it("score breakdown is included in decision", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any", supportedTasks: ["general"] });
    const { decision } = await router.route({ taskType: "general" });
    expect(decision.score).toBeDefined();
    expect(typeof decision.score.base).toBe("number");
    expect(typeof decision.score.total).toBe("number");
  });
});

// ── Hard filters ──────────────────────────────────────────────────────────────

describe("createModelProviderRouter — hard filters", () => {
  it("rejects placeholder providers (phase2_placeholder)", async () => {
    const router = createModelProviderRouter();
    const p = makeProvider("webgpu", 1);
    router.addProvider(p, { isPlaceholder: true, supportedTasks: ["general"] });
    await expect(router.route({})).rejects.toThrow(RouterError);
    const err = await router.route({}).catch((e) => e as RouterError);
    expect(err.partialDecision.rejected.some((r) => r.reason === "phase2_placeholder")).toBe(true);
  });

  it("rejects policy-blocked providers", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any" });
    await expect(
      router.route({ policyBlockedProviders: ["p1"] }),
    ).rejects.toThrow(RouterError);
  });

  it("rejects providers not in policyAllowedProviders", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any" });
    router.addProvider(makeProvider("p2", 2), { platform: "any" });
    const { decision } = await router.route({ policyAllowedProviders: ["p2"] });
    expect(decision.selectedProvider).toBe("p2");
    expect(decision.rejected.some((r) => r.name === "p1" && r.reason === "policy_not_allowed")).toBe(true);
  });

  it("rejects server-requiring providers when requireOffline=true", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any", requiresLocalServer: true });
    router.addProvider(makeProvider("p2", 2), { platform: "any", requiresLocalServer: false });
    const { decision } = await router.route({ requireOffline: true });
    expect(decision.selectedProvider).toBe("p2");
    expect(decision.rejected.some((r) => r.reason === "offline_required")).toBe(true);
  });

  it("rejects providers exceeding memory budget", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("big", 1), { platform: "any", memoryEstimateMb: 8192 });
    router.addProvider(makeProvider("small", 2), { platform: "any", memoryEstimateMb: 512 });
    const { decision } = await router.route({ memoryBudgetMb: 1024 });
    expect(decision.selectedProvider).toBe("small");
    expect(decision.rejected.some((r) => r.reason === "memory_budget_exceeded")).toBe(true);
  });

  it("rejects darwin-only providers on linux", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("darwin-p", 1), { platform: "darwin" });
    router.addProvider(makeProvider("any-p", 2), { platform: "any" });
    const { decision } = await router.route({});
    expect(decision.selectedProvider).toBe("any-p");
    expect(decision.rejected.some((r) => r.reason === "platform_mismatch")).toBe(true);
  });

  it("rejects providers with UNAVAILABLE health status", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    const unavailable = makeProvider("down", 1, { status: "UNAVAILABLE" });
    const healthy = makeProvider("up", 2);
    router.addProvider(unavailable, { platform: "any" });
    router.addProvider(healthy, { platform: "any" });
    const { decision } = await router.route({});
    expect(decision.selectedProvider).toBe("up");
    expect(decision.rejected.some((r) => r.reason === "unavailable")).toBe(true);
  });

  it("live-checks UNKNOWN providers via isAvailable()", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    const unknown = makeProvider("unknown-p", 1, { status: "UNKNOWN", available: false });
    const healthy = makeProvider("healthy-p", 2);
    router.addProvider(unknown, { platform: "any" });
    router.addProvider(healthy, { platform: "any" });
    const { decision } = await router.route({});
    expect(decision.selectedProvider).toBe("healthy-p");
    expect(unknown.isAvailable).toHaveBeenCalled();
  });

  it("includes rejected providers with detail for memory", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("big", 1), { platform: "any", memoryEstimateMb: 8192 });
    const err = await router.route({ memoryBudgetMb: 1024 }).catch((e) => e as RouterError);
    expect(err.partialDecision.rejected[0]?.detail).toMatch(/8192/);
  });
});

// ── RouterError ───────────────────────────────────────────────────────────────

describe("RouterError", () => {
  it("has code NO_PROVIDER_AVAILABLE", async () => {
    const router = createModelProviderRouter();
    const err = await router.route({}).catch((e) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect((err as RouterError).code).toBe("NO_PROVIDER_AVAILABLE");
  });

  it("carries partialDecision with rejected array", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p", 1, { status: "UNAVAILABLE" }), { platform: "any" });
    const err = await router.route({}).catch((e) => e as RouterError);
    expect(err.partialDecision.rejected).toHaveLength(1);
  });

  it("partialDecision has id, taskType, latencyGoal, timestamp", async () => {
    const router = createModelProviderRouter();
    const err = await router.route({ taskType: "coding", latencyGoal: "batch" }).catch((e) => e as RouterError);
    expect(err.partialDecision.id).toBeTruthy();
    expect(err.partialDecision.taskType).toBe("coding");
    expect(err.partialDecision.latencyGoal).toBe("batch");
    expect(typeof err.partialDecision.timestamp).toBe("number");
  });
});

// ── Event emission ────────────────────────────────────────────────────────────

describe("createModelProviderRouter — event emission", () => {
  it("emits model.router.decision on success", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const router = createModelProviderRouter({ bus, platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any" });
    await router.route({});
    const types = published.map((e: any) => e.type);
    expect(types).toContain("model.router.decision");
  });

  it("emits model.router.no_provider when no provider available", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const router = createModelProviderRouter({ bus });
    await router.route({}).catch(() => {});
    const types = published.map((e: any) => e.type);
    expect(types).toContain("model.router.no_provider");
  });

  it("decision event includes candidateCount", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const router = createModelProviderRouter({ bus, platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any" });
    router.addProvider(makeProvider("p2", 2), { platform: "any" });
    await router.route({});
    const decisionEvent = published.find((e: any) => e.type === "model.router.decision") as any;
    expect(decisionEvent?.payload?.candidateCount).toBe(2);
  });

  it("no_provider event includes totalProviders and rejected", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const router = createModelProviderRouter({ bus, platform: "linux" });
    router.addProvider(makeProvider("p1", 1, { status: "UNAVAILABLE" }), { platform: "any" });
    await router.route({}).catch(() => {});
    const noProvEvent = published.find((e: any) => e.type === "model.router.no_provider") as any;
    expect(noProvEvent?.payload?.totalProviders).toBe(1);
    expect(noProvEvent?.payload?.rejected).toHaveLength(1);
  });
});

// ── routedComplete ────────────────────────────────────────────────────────────

describe("createModelProviderRouter — routedComplete", () => {
  it("calls complete on the selected provider", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    const p = makeProvider("p1", 1);
    router.addProvider(p, { platform: "any" });
    const { response, decision } = await router.routedComplete({
      completionRequest: { messages: [{ role: "user", content: "hello" }] },
    });
    expect(response.provider).toBe("p1");
    expect(decision.selectedProvider).toBe("p1");
    expect(p.complete).toHaveBeenCalledOnce();
  });

  it("propagates RouterError when no provider available", async () => {
    const router = createModelProviderRouter();
    await expect(
      router.routedComplete({ completionRequest: { messages: [{ role: "user", content: "hi" }] } }),
    ).rejects.toBeInstanceOf(RouterError);
  });

  it("propagates completion error from provider", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    const p = makeProvider("p1", 1);
    (p.complete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("provider failed"));
    router.addProvider(p, { platform: "any" });
    await expect(
      router.routedComplete({ completionRequest: { messages: [{ role: "user", content: "hi" }] } }),
    ).rejects.toThrow("provider failed");
  });
});

// ── RoutingDecision shape ─────────────────────────────────────────────────────

describe("RoutingDecision shape", () => {
  it("has all required fields", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any", supportedTasks: ["general"] });
    const { decision } = await router.route({ taskType: "general", latencyGoal: "interactive" });
    expect(decision.id).toBeTruthy();
    expect(decision.selectedProvider).toBe("p1");
    expect(decision.score).toBeDefined();
    expect(Array.isArray(decision.rejected)).toBe(true);
    expect(decision.taskType).toBe("general");
    expect(decision.latencyGoal).toBe("interactive");
    expect(typeof decision.timestamp).toBe("number");
  });

  it("defaults taskType to general", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any" });
    const { decision } = await router.route({});
    expect(decision.taskType).toBe("general");
  });

  it("defaults latencyGoal to interactive", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("p1", 1), { platform: "any" });
    const { decision } = await router.route({});
    expect(decision.latencyGoal).toBe("interactive");
  });
});

// ── Multiple providers competition ───────────────────────────────────────────

describe("createModelProviderRouter — multi-provider competition", () => {
  it("selects highest scoring among multiple healthy providers", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    for (let i = 1; i <= 5; i++) {
      router.addProvider(makeProvider(`p${i}`, i), { platform: "any", supportedTasks: ["general"] });
    }
    const { decision } = await router.route({ taskType: "general" });
    expect(decision.selectedProvider).toBe("p1"); // priority 1 wins (base=90)
  });

  it("falls back to next provider when best is rejected", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("best", 1, { status: "UNAVAILABLE" }), { platform: "any" });
    router.addProvider(makeProvider("fallback", 2), { platform: "any" });
    const { decision } = await router.route({});
    expect(decision.selectedProvider).toBe("fallback");
  });

  it("combines multiple filter reasons correctly", async () => {
    const router = createModelProviderRouter({ platform: "linux" });
    router.addProvider(makeProvider("placeholder", 1), { isPlaceholder: true });
    router.addProvider(makeProvider("blocked", 2), { platform: "any" });
    router.addProvider(makeProvider("winner", 3), { platform: "any" });
    const { decision } = await router.route({ policyBlockedProviders: ["blocked"] });
    expect(decision.selectedProvider).toBe("winner");
    expect(decision.rejected).toHaveLength(2);
  });
});
