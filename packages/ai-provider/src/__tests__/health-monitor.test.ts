import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHealthMonitor } from "../health-monitor.ts";
import type { ModelProviderApi } from "../index.ts";

// ── Mock provider helper ──────────────────────────────────────────────────────

function makeProvider(name: string, available: boolean, status: "HEALTHY" | "UNAVAILABLE" | "UNKNOWN" = "UNKNOWN"): ModelProviderApi {
  return {
    get name() { return name; },
    get displayName() { return name; },
    get kind() { return "llm" as const; },
    get priority() { return 1; },
    getHealth: vi.fn(() => ({ status, latencyMs: 10, checkedAt: Date.now() })),
    isAvailable: vi.fn(() => Promise.resolve(available)),
    boot: vi.fn(() => Promise.resolve()),
    shutdown: vi.fn(() => Promise.resolve()),
    complete: vi.fn(() => Promise.resolve({} as any)),
  };
}

// ── Basic API ─────────────────────────────────────────────────────────────────

describe("createHealthMonitor — basic API", () => {
  it("starts with empty statuses", () => {
    const monitor = createHealthMonitor();
    expect(monitor.getStatuses()).toHaveLength(0);
  });

  it("addProvider registers a provider", () => {
    const monitor = createHealthMonitor();
    monitor.addProvider(makeProvider("p1", true));
    // no status until checkNow called
    expect(monitor.getStatuses()).toHaveLength(0);
  });

  it("removeProvider removes provider and its status", async () => {
    const monitor = createHealthMonitor();
    const p = makeProvider("p1", true);
    monitor.addProvider(p);
    await monitor.checkNow();
    monitor.removeProvider("p1");
    expect(monitor.getStatuses()).toHaveLength(0);
  });

  it("removeProvider on unknown name is a no-op", () => {
    const monitor = createHealthMonitor();
    expect(() => monitor.removeProvider("nonexistent")).not.toThrow();
  });
});

// ── checkNow ──────────────────────────────────────────────────────────────────

describe("createHealthMonitor — checkNow", () => {
  it("sets status HEALTHY for available provider", async () => {
    const monitor = createHealthMonitor();
    monitor.addProvider(makeProvider("p1", true));
    await monitor.checkNow();
    const statuses = monitor.getStatuses();
    expect(statuses[0]?.status).toBe("HEALTHY");
  });

  it("sets status UNAVAILABLE for unavailable provider", async () => {
    const monitor = createHealthMonitor();
    monitor.addProvider(makeProvider("p1", false));
    await monitor.checkNow();
    expect(monitor.getStatuses()[0]?.status).toBe("UNAVAILABLE");
  });

  it("records checkedAt timestamp", async () => {
    const monitor = createHealthMonitor();
    monitor.addProvider(makeProvider("p1", true));
    const before = Date.now();
    await monitor.checkNow();
    expect(monitor.getStatuses()[0]?.checkedAt).toBeGreaterThanOrEqual(before);
  });

  it("checks all providers", async () => {
    const monitor = createHealthMonitor();
    const p1 = makeProvider("p1", true);
    const p2 = makeProvider("p2", false);
    monitor.addProvider(p1);
    monitor.addProvider(p2);
    await monitor.checkNow();
    expect(monitor.getStatuses()).toHaveLength(2);
    expect(p1.isAvailable).toHaveBeenCalled();
    expect(p2.isAvailable).toHaveBeenCalled();
  });

  it("handles provider.isAvailable() throwing", async () => {
    const monitor = createHealthMonitor();
    const p = makeProvider("p1", false);
    (p.isAvailable as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    monitor.addProvider(p);
    await expect(monitor.checkNow()).resolves.toBeUndefined();
    expect(monitor.getStatuses()[0]?.status).toBe("UNAVAILABLE");
  });
});

// ── Event emission ────────────────────────────────────────────────────────────

describe("createHealthMonitor — event emission", () => {
  it("emits ai.provider.connected on UNKNOWN → HEALTHY transition", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const monitor = createHealthMonitor({ bus });
    monitor.addProvider(makeProvider("p1", true));
    await monitor.checkNow();
    expect(published.some((e: any) => e.type === "ai.provider.connected")).toBe(true);
  });

  it("emits ai.provider.failed on UNKNOWN → UNAVAILABLE transition", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const monitor = createHealthMonitor({ bus });
    monitor.addProvider(makeProvider("p1", false));
    await monitor.checkNow();
    expect(published.some((e: any) => e.type === "ai.provider.failed")).toBe(true);
  });

  it("does NOT emit event when status stays HEALTHY", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const monitor = createHealthMonitor({ bus });
    monitor.addProvider(makeProvider("p1", true));
    await monitor.checkNow(); // UNKNOWN → HEALTHY (emits connected)
    published.length = 0;
    await monitor.checkNow(); // HEALTHY → HEALTHY (no event)
    expect(published).toHaveLength(0);
  });

  it("emits ai.provider.connected on UNAVAILABLE → HEALTHY transition", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const monitor = createHealthMonitor({ bus });
    const p = makeProvider("p1", false);
    monitor.addProvider(p);
    await monitor.checkNow(); // UNKNOWN → UNAVAILABLE
    published.length = 0;

    (p.isAvailable as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
    await monitor.checkNow(); // UNAVAILABLE → HEALTHY
    expect(published.some((e: any) => e.type === "ai.provider.connected")).toBe(true);
  });

  it("connected event payload includes providerId and latencyMs", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const monitor = createHealthMonitor({ bus });
    monitor.addProvider(makeProvider("p1", true));
    await monitor.checkNow();
    const event = published.find((e: any) => e.type === "ai.provider.connected") as any;
    expect(event?.payload?.providerId).toBe("p1");
    expect(typeof event?.payload?.latencyMs).toBe("number");
  });

  it("failed event payload includes error field", async () => {
    const published: unknown[] = [];
    const bus = { publish: vi.fn((e) => { published.push(e); return Promise.resolve(); }), subscribe: vi.fn(), unsubscribe: vi.fn(), getRecentEvents: vi.fn(() => []) } as any;
    const monitor = createHealthMonitor({ bus });
    monitor.addProvider(makeProvider("p1", false));
    await monitor.checkNow();
    const event = published.find((e: any) => e.type === "ai.provider.failed") as any;
    expect(event?.payload?.error).toBeTruthy();
  });
});

// ── start / stop ──────────────────────────────────────────────────────────────

describe("createHealthMonitor — start / stop", () => {
  it("start does not throw", () => {
    const monitor = createHealthMonitor({ intervalMs: 60_000 });
    expect(() => monitor.start()).not.toThrow();
    monitor.stop();
  });

  it("stop does not throw when not started", () => {
    const monitor = createHealthMonitor();
    expect(() => monitor.stop()).not.toThrow();
  });

  it("start is idempotent", () => {
    const monitor = createHealthMonitor({ intervalMs: 60_000 });
    monitor.start();
    monitor.start();
    monitor.stop();
    // no error and no double-interval
  });
});
