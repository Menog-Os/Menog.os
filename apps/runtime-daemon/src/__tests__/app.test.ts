import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { createEventBus } from "@menog-os/event-bus";
import { createAgentRegistry } from "@menog-os/agent-kernel";
import { createPolicyEngine } from "@menog-os/policy-engine";
import { createLocalStore, createAuditLog } from "@menog-os/local-store";
import { createMenogOSRuntime } from "@menog-os/runtime-core";
import { buildApp } from "../app.ts";
import type { AppInstance } from "../app.ts";

// ── Test stack ────────────────────────────────────────────────────────────────

async function makeApp(): Promise<AppInstance> {
  const bus = createEventBus();
  const agentRegistry = createAgentRegistry({ bus });
  const policyEngine = createPolicyEngine({ bus });
  const store = createLocalStore({ bus });
  const auditLog = createAuditLog({ store, bus, secret: "test-secret" });
  const runtime = createMenogOSRuntime({
    eventBus: bus,
    localStore: store,
    policyEngine,
    agentRegistry,
  });
  await runtime.boot();
  return buildApp({ runtime, agentRegistry, policyEngine, auditLog, store, bus, skipLocalhostCheck: true });
}

// ── Shared app instance (state is shared across suites within this file) ──────

let app: AppInstance;

beforeAll(async () => {
  app = await makeApp();
});

afterAll(async () => {
  await app.close();
});

// ── GET /health ───────────────────────────────────────────────────────────────

describe("GET /health", () => {
  it("returns 200 with ok:true and runtime state", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ ok: boolean; state: string; version: string }>();
    expect(body.ok).toBe(true);
    expect(body.state).toBe("running");
    expect(typeof body.version).toBe("string");
  });
});

// ── GET /runtime/status ───────────────────────────────────────────────────────

describe("GET /runtime/status", () => {
  it("returns full status with agentCount and eventCount", async () => {
    const res = await app.inject({ method: "GET", url: "/runtime/status" });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body["state"]).toBe("running");
    expect(typeof body["agentCount"]).toBe("number");
    expect(typeof body["eventCount"]).toBe("number");
    expect(Array.isArray(body["subsystems"])).toBe(true);
  });
});

// ── POST /agents/register ─────────────────────────────────────────────────────

describe("POST /agents/register", () => {
  const VALID_PAYLOAD = {
    id: "agt-001",
    name: "Test Worker",
    type: "WORKER",
    capabilities: ["fs.read"],
    version: "1.0.0",
    entrypoint: "agent.ts",
  };

  it("registers a valid agent and returns 201 with REGISTERED state", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/register",
      payload: VALID_PAYLOAD,
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ id: string; state: string }>();
    expect(body.id).toBe("agt-001");
    expect(body.state).toBe("REGISTERED");
  });

  it("returns 409 for a duplicate agent id", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/register",
      payload: VALID_PAYLOAD,
    });
    expect(res.statusCode).toBe(409);
  });

  it("returns 400 when id is missing", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/register",
      payload: { name: "No ID", type: "WORKER", capabilities: [], version: "1.0.0", entrypoint: "a.ts" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when type is invalid", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/register",
      payload: { ...VALID_PAYLOAD, id: "agt-bad", type: "INVALID_TYPE" },
    });
    expect(res.statusCode).toBe(400);
  });
});

// ── GET /agents ───────────────────────────────────────────────────────────────

describe("GET /agents", () => {
  it("returns agents array containing registered agents", async () => {
    const res = await app.inject({ method: "GET", url: "/agents" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ agents: unknown[] }>();
    expect(Array.isArray(body.agents)).toBe(true);
    expect(body.agents.length).toBeGreaterThanOrEqual(1);
  });
});

// ── POST /agents/:id/state ────────────────────────────────────────────────────

describe("POST /agents/:id/state", () => {
  it("transitions agt-001 to ACTIVE", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/agt-001/state",
      payload: { state: "ACTIVE" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ state: string }>().state).toBe("ACTIVE");
  });

  it("transitions agt-001 ACTIVE → PAUSED", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/agt-001/state",
      payload: { state: "PAUSED" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ state: string }>().state).toBe("PAUSED");
  });

  it("returns 400 for invalid state value", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/agt-001/state",
      payload: { state: "FLYING" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 404 for unknown agent id", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/nonexistent/state",
      payload: { state: "ACTIVE" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("returns 422 for an invalid state transition", async () => {
    // Register a fresh agent, put it in STOPPED, then try to ACTIVE it
    await app.inject({
      method: "POST",
      url: "/agents/register",
      payload: {
        id: "agt-transition-test",
        name: "Transition Test",
        type: "WORKER",
        capabilities: [],
        version: "1.0.0",
        entrypoint: "a.ts",
      },
    });
    await app.inject({
      method: "POST",
      url: "/agents/agt-transition-test/state",
      payload: { state: "ACTIVE" },
    });
    await app.inject({
      method: "POST",
      url: "/agents/agt-transition-test/state",
      payload: { state: "STOPPED" },
    });
    // STOPPED → ACTIVE is invalid
    const res = await app.inject({
      method: "POST",
      url: "/agents/agt-transition-test/state",
      payload: { state: "ACTIVE" },
    });
    expect(res.statusCode).toBe(422);
  });
});

// ── POST /policy/evaluate ─────────────────────────────────────────────────────

describe("POST /policy/evaluate", () => {
  const VALID_REQUEST = {
    agentId: "agt-001",
    action: "read",
    capability: "fs.read",
    resource: "/workspace/file.txt",
  };

  it("returns a policy decision with verdict and agentId", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: VALID_REQUEST,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ verdict: string; agentId: string }>();
    expect(typeof body.verdict).toBe("string");
    expect(body.agentId).toBe("agt-001");
  });

  it("returns DENY when no policy is configured for the agent", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: VALID_REQUEST,
    });
    expect(res.json<{ verdict: string }>().verdict).toBe("DENY");
  });

  it("returns 400 when agentId is empty", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: { ...VALID_REQUEST, agentId: "" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when required fields are missing", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: { agentId: "agt-001" },
    });
    expect(res.statusCode).toBe(400);
  });
});

// ── GET /audit ────────────────────────────────────────────────────────────────

describe("GET /audit", () => {
  it("returns 200 with records array", async () => {
    const res = await app.inject({ method: "GET", url: "/audit" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ records: unknown[] }>();
    expect(Array.isArray(body.records)).toBe(true);
  });
});

// ── GET /events ───────────────────────────────────────────────────────────────

describe("GET /events", () => {
  it("returns 200 with events array", async () => {
    const res = await app.inject({ method: "GET", url: "/events" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ events: unknown[] }>();
    expect(Array.isArray(body.events)).toBe(true);
  });

  it("events array is non-empty after boot (runtime emitted boot events)", async () => {
    const res = await app.inject({ method: "GET", url: "/events" });
    expect(res.json<{ events: unknown[] }>().events.length).toBeGreaterThan(0);
  });
});

// ── GET /policy/decisions ─────────────────────────────────────────────────────

describe("GET /policy/decisions", () => {
  it("returns 200 with records array", async () => {
    const res = await app.inject({ method: "GET", url: "/policy/decisions" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ records: unknown[] }>();
    expect(Array.isArray(body.records)).toBe(true);
  });
});
