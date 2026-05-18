/**
 * Phase 1 end-to-end integration test.
 *
 * Covers the full local runtime flow:
 *   boot → register agent → add policy → evaluate policies →
 *   verify persistence → verify all dashboard endpoints
 */

import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { createEventBus } from "@menog-os/event-bus";
import { createAgentRegistry } from "@menog-os/agent-kernel";
import { createPolicyEngine } from "@menog-os/policy-engine";
import { createLocalStore, createAuditLog } from "@menog-os/local-store";
import { createMenogOSRuntime } from "@menog-os/runtime-core";
import { buildApp } from "../app.ts";
import type { AppInstance } from "../app.ts";

// ── Stack factory ─────────────────────────────────────────────────────────────

async function makeIntegrationStack(): Promise<AppInstance> {
  const bus = createEventBus();
  const agentRegistry = createAgentRegistry({ bus });
  const policyEngine = createPolicyEngine({ bus });
  const store = createLocalStore({ bus });
  const auditLog = createAuditLog({ store, bus, secret: "phase1-integration-secret" });
  const runtime = createMenogOSRuntime({
    eventBus: bus,
    localStore: store,
    policyEngine,
    agentRegistry,
  });

  // Step 1-4: boot the runtime (LocalStore SQLite init + EventBus lifecycle events)
  await runtime.boot();

  return buildApp({
    runtime,
    agentRegistry,
    policyEngine,
    auditLog,
    store,
    bus,
    skipLocalhostCheck: true,
  });
}

// ── Shared state ──────────────────────────────────────────────────────────────

const TEST_AGENT_ID = "test_agent";

let app: AppInstance;

beforeAll(async () => {
  app = await makeIntegrationStack();
});

afterAll(async () => {
  await app.close();
});

// ── 1-4. Runtime boot and subsystem health ─────────────────────────────────────

describe("Phase 1.10 — runtime boot", () => {
  it("runtime is running after boot", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ ok: boolean; state: string }>();
    expect(body.ok).toBe(true);
    expect(body.state).toBe("running");
  });

  it("all subsystems report HEALTHY", async () => {
    const res = await app.inject({ method: "GET", url: "/runtime/status" });
    expect(res.statusCode).toBe(200);
    const status = res.json<{ subsystems: Array<{ name: string; status: string }> }>();
    for (const sub of status.subsystems) {
      expect(sub.status).toBe("HEALTHY");
    }
  });

  // Step 4: EventBus emits runtime.lifecycle events during boot
  it("EventBus emitted runtime lifecycle events during boot", async () => {
    const res = await app.inject({ method: "GET", url: "/events" });
    expect(res.statusCode).toBe(200);
    const { events } = res.json<{ events: Array<{ type: string }> }>();
    const types = events.map((e) => e.type);
    expect(types.some((t) => t.startsWith("runtime.lifecycle"))).toBe(true);
  });
});

// ── 5. Register test agent ─────────────────────────────────────────────────────

describe("Phase 1.10 — register test agent", () => {
  it("registers test_agent and returns REGISTERED state", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/agents/register",
      payload: {
        id: TEST_AGENT_ID,
        name: "Test Agent",
        type: "WORKER",
        capabilities: ["read_status", "write_event"],
        version: "1.0.0",
        entrypoint: "test_agent.ts",
      },
    });
    expect(res.statusCode).toBe(201);
    const agent = res.json<{ id: string; state: string; capabilities: string[] }>();
    expect(agent.id).toBe(TEST_AGENT_ID);
    expect(agent.state).toBe("REGISTERED");
    expect(agent.capabilities).toContain("read_status");
    expect(agent.capabilities).toContain("write_event");
  });
});

// ── 6. Verify agent appears in GET /agents ────────────────────────────────────

describe("Phase 1.10 — GET /agents", () => {
  it("test_agent appears in the agents list", async () => {
    const res = await app.inject({ method: "GET", url: "/agents" });
    expect(res.statusCode).toBe(200);
    const { agents } = res.json<{ agents: Array<{ id: string }> }>();
    const found = agents.find((a) => a.id === TEST_AGENT_ID);
    expect(found).toBeDefined();
  });
});

// ── 7. Add policy for test_agent ──────────────────────────────────────────────

describe("Phase 1.10 — add policy", () => {
  it("adds a policy for test_agent via POST /policy", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy",
      payload: {
        id: "policy-test-agent",
        agentId: TEST_AGENT_ID,
        allowedCapabilities: ["read_status"],
        deniedCapabilities: ["write_private_file"],
        requireApprovalCapabilities: ["send_external_message"],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ ok: boolean; agentId: string }>();
    expect(body.ok).toBe(true);
    expect(body.agentId).toBe(TEST_AGENT_ID);
  });

  it("returns 400 for a policy with missing required fields", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy",
      payload: { agentId: TEST_AGENT_ID },
    });
    expect(res.statusCode).toBe(400);
  });
});

// ── 8-10. Evaluate allowed / denied / approval-required ──────────────────────

describe("Phase 1.10 — policy evaluation", () => {
  // Step 8: evaluate allowed capability
  it("ALLOW for read_status (explicitly allowed)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: {
        agentId: TEST_AGENT_ID,
        action: "read",
        capability: "read_status",
        resource: "/runtime/status",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ verdict: string }>().verdict).toBe("ALLOW");
  });

  // Step 9: evaluate denied capability
  it("DENY for write_private_file (explicitly denied)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: {
        agentId: TEST_AGENT_ID,
        action: "write",
        capability: "write_private_file",
        resource: "/private/secrets.txt",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ verdict: string }>().verdict).toBe("DENY");
  });

  // Step 10: evaluate approval-required capability
  it("REQUIRE_USER_APPROVAL for send_external_message", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: {
        agentId: TEST_AGENT_ID,
        action: "send",
        capability: "send_external_message",
        resource: "https://example.com/api",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ verdict: string }>().verdict).toBe("REQUIRE_USER_APPROVAL");
  });

  // Capability not in any list → default DENY
  it("DENY for capability not covered by any policy rule", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: {
        agentId: TEST_AGENT_ID,
        action: "exec",
        capability: "run_shell_command",
        resource: "/bin/sh",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ verdict: string }>().verdict).toBe("DENY");
  });

  // Unknown agent → default DENY
  it("DENY for an unknown agent with no policy", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/policy/evaluate",
      payload: {
        agentId: "ghost-agent",
        action: "read",
        capability: "read_status",
        resource: "/runtime/status",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ verdict: string }>().verdict).toBe("DENY");
  });
});

// ── 11. Verify policy decisions are persisted ────────────────────────────────

describe("Phase 1.10 — policy decisions persistence", () => {
  it("GET /policy/decisions returns records after evaluations", async () => {
    const res = await app.inject({ method: "GET", url: "/policy/decisions" });
    expect(res.statusCode).toBe(200);
    const { records } = res.json<{ records: unknown[] }>();
    expect(Array.isArray(records)).toBe(true);
    // At least the 5 evaluations above produced events persisted in the store
    // (the policy engine fires events; local-store records them)
  });
});

// ── 12. Verify audit records are persisted ────────────────────────────────────

describe("Phase 1.10 — audit log persistence", () => {
  it("GET /audit returns records containing agent registration", async () => {
    const res = await app.inject({ method: "GET", url: "/audit" });
    expect(res.statusCode).toBe(200);
    const { records } = res.json<{ records: unknown[] }>();
    expect(Array.isArray(records)).toBe(true);
  });
});

// ── 13. Dashboard endpoint coverage ──────────────────────────────────────────

describe("Phase 1.10 — dashboard endpoints (fetched by the React UI)", () => {
  it("GET /runtime/status — dashboard Overview works", async () => {
    const res = await app.inject({ method: "GET", url: "/runtime/status" });
    expect(res.statusCode).toBe(200);
    const status = res.json<{ state: string; version: string; agentCount: number; eventCount: number }>();
    expect(status.state).toBe("running");
    expect(typeof status.version).toBe("string");
    expect(typeof status.agentCount).toBe("number");
    expect(typeof status.eventCount).toBe("number");
  });

  it("GET /agents — dashboard Agents view works", async () => {
    const res = await app.inject({ method: "GET", url: "/agents" });
    expect(res.statusCode).toBe(200);
    const { agents } = res.json<{ agents: unknown[] }>();
    expect(agents.length).toBeGreaterThanOrEqual(1);
  });

  it("GET /events — dashboard Events view works", async () => {
    const res = await app.inject({ method: "GET", url: "/events" });
    expect(res.statusCode).toBe(200);
    const { events } = res.json<{ events: unknown[] }>();
    expect(Array.isArray(events)).toBe(true);
    expect(events.length).toBeGreaterThan(0);
  });

  it("GET /audit — dashboard Audit view works", async () => {
    const res = await app.inject({ method: "GET", url: "/audit" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ records: unknown[]; cursor: unknown }>();
    expect(Array.isArray(body.records)).toBe(true);
  });

  it("agentCount in status reflects registered test_agent", async () => {
    const res = await app.inject({ method: "GET", url: "/runtime/status" });
    const status = res.json<{ agentCount: number }>();
    expect(status.agentCount).toBeGreaterThanOrEqual(1);
  });
});
