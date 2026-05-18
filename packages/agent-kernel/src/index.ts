// Phase 1 tracks agents only. Skill execution starts in Phase 2.
// No skill execution, no network access in Phase 1.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";

// ── Agent types ───────────────────────────────────────────────────────────────

export type AgentType = "WORKER" | "ORCHESTRATOR" | "OBSERVER" | "GATEWAY";

export type AgentLifecycleState =
  | "REGISTERED"
  | "ACTIVE"
  | "PAUSED"
  | "STOPPED"
  | "ERROR";

export interface AgentManifest {
  readonly id: string;
  readonly name: string;
  readonly type: AgentType;
  readonly capabilities: readonly string[];
  readonly version: string;
  readonly entrypoint: string;
  readonly schemaVersion: number;
}

// AgentInput is the public registration payload (schemaVersion defaults to 1)
export interface AgentInput {
  readonly id: string;
  readonly name: string;
  readonly type: AgentType;
  readonly capabilities: readonly string[];
  readonly version: string;
  readonly entrypoint: string;
  readonly schemaVersion?: number;
}

export interface AgentRecord {
  readonly id: string;
  readonly name: string;
  readonly type: AgentType;
  readonly state: AgentLifecycleState;
  readonly capabilities: readonly string[];
  readonly version: string;
  readonly entrypoint: string;
  readonly createdAt: number;
  readonly lastActiveAt: number | null;
  readonly errorReason: string | null;
  readonly schemaVersion: number;
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class AgentRegistryError extends Error {
  readonly code: AgentRegistryErrorCode;
  readonly agentId?: string;

  constructor(code: AgentRegistryErrorCode, message: string, agentId?: string) {
    super(message);
    this.name = "AgentRegistryError";
    this.code = code;
    this.agentId = agentId;
  }
}

export const AgentRegistryErrorCode = {
  DUPLICATE_ID: "DUPLICATE_ID",
  AGENT_NOT_FOUND: "AGENT_NOT_FOUND",
  INVALID_TRANSITION: "INVALID_TRANSITION",
  INVALID_INPUT: "INVALID_INPUT",
  REGISTRY_NOT_RUNNING: "REGISTRY_NOT_RUNNING",
  REGISTRY_FULL: "REGISTRY_FULL",
} as const;

export type AgentRegistryErrorCode =
  (typeof AgentRegistryErrorCode)[keyof typeof AgentRegistryErrorCode];

// ── Minimal audit interface (duck-typed; satisfied by AuditLogApi) ─────────────

export interface AgentKernelAuditLog {
  append(entry: {
    actor: string;
    action: string;
    resource: string;
    decision: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL" | "INFO";
    reason: string;
    correlationId?: string;
  }): Promise<unknown>;
}

// ── Filters / stats ───────────────────────────────────────────────────────────

export interface AgentListFilter {
  state?: AgentLifecycleState;
  type?: AgentType;
}

export interface RegistryStats {
  readonly total: number;
  readonly byState: Readonly<Record<AgentLifecycleState, number>>;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface AgentRegistryOptions {
  bus: EventBusApi;
  maxAgents?: number;
  auditLog?: AgentKernelAuditLog;
}

export interface AgentRegistryApi {
  readonly name: "agent-registry";
  readonly critical: false;

  // Lifecycle
  boot(): Promise<void>;
  shutdown(): Promise<void>;

  // Phase 1.5-compat synchronous API
  register(manifest: AgentManifest): AgentRecord;
  activate(id: string): AgentRecord;
  pause(id: string): AgentRecord;
  resume(id: string): AgentRecord;
  stop(id: string): AgentRecord;
  error(id: string, reason: string): AgentRecord;
  getById(id: string): AgentRecord | null;
  list(filter?: AgentListFilter): readonly AgentRecord[];
  getStats(): RegistryStats;

  // Phase 1.6 async API
  registerAgent(input: AgentInput): Promise<AgentRecord>;
  getAgent(id: string): AgentRecord | undefined;
  listAgents(): readonly AgentRecord[];
  setAgentState(id: string, state: AgentLifecycleState, reason?: string): Promise<AgentRecord>;
  hasCapability(agentId: string, capability: string): boolean;
  removeAgent(id: string): Promise<void>;
}

// ── State machine ─────────────────────────────────────────────────────────────

const VALID_TRANSITIONS: Partial<Record<AgentLifecycleState, AgentLifecycleState[]>> = {
  REGISTERED: ["ACTIVE", "STOPPED", "ERROR"],
  ACTIVE: ["PAUSED", "STOPPED", "ERROR"],
  PAUSED: ["ACTIVE", "STOPPED", "ERROR"],
  STOPPED: [],
  ERROR: [],
};

// ── Factory ───────────────────────────────────────────────────────────────────

export function createAgentRegistry(options: AgentRegistryOptions): AgentRegistryApi {
  const { bus, maxAgents = 1000, auditLog } = options;
  let running = false;

  const store = new Map<string, AgentRecord>();
  const counts: Record<AgentLifecycleState, number> = {
    REGISTERED: 0,
    ACTIVE: 0,
    PAUSED: 0,
    STOPPED: 0,
    ERROR: 0,
  };

  function emit(type: string, payload: unknown): void {
    if (!running) return;
    bus.publish(createRuntimeEvent({ type, source: "agent-registry", payload })).catch(() => {});
  }

  function audit(action: string, agentId: string, reason: string): void {
    auditLog?.append({
      actor: "agent-registry",
      action,
      resource: agentId,
      decision: "INFO",
      reason,
    }).catch(() => {});
  }

  function getOrThrow(id: string): AgentRecord {
    const record = store.get(id);
    if (!record) throw new AgentRegistryError("AGENT_NOT_FOUND", `Agent ${id} not found`, id);
    return record;
  }

  function assertRunning(): void {
    if (!running) throw new AgentRegistryError("REGISTRY_NOT_RUNNING", "Registry is not running");
  }

  function transition(id: string, to: AgentLifecycleState, errorReason?: string): AgentRecord {
    assertRunning();
    const record = getOrThrow(id);
    const allowed = VALID_TRANSITIONS[record.state] ?? [];
    if (!allowed.includes(to)) {
      throw new AgentRegistryError(
        "INVALID_TRANSITION",
        `Cannot transition ${record.id} from ${record.state} to ${to}`,
        id,
      );
    }
    const now = Date.now();
    const updated: AgentRecord = Object.freeze({
      ...record,
      state: to,
      lastActiveAt:
        to === "ACTIVE" ? now : record.state === "ACTIVE" ? now : record.lastActiveAt,
      errorReason: to === "ERROR" ? (errorReason ?? null) : record.errorReason,
    });
    counts[record.state]--;
    counts[to]++;
    store.set(id, updated);
    return updated;
  }

  function validateInput(input: AgentInput): void {
    if (!input.id?.trim()) {
      throw new AgentRegistryError("INVALID_INPUT", "Agent id is required");
    }
    if (!input.name?.trim()) {
      throw new AgentRegistryError("INVALID_INPUT", "Agent name is required");
    }
    if (!input.type) {
      throw new AgentRegistryError("INVALID_INPUT", "Agent type is required");
    }
    if (!Array.isArray(input.capabilities)) {
      throw new AgentRegistryError("INVALID_INPUT", "Agent capabilities must be an array");
    }
    if (!input.version?.trim()) {
      throw new AgentRegistryError("INVALID_INPUT", "Agent version is required");
    }
    if (!input.entrypoint?.trim()) {
      throw new AgentRegistryError("INVALID_INPUT", "Agent entrypoint is required");
    }
  }

  return {
    name: "agent-registry",
    critical: false,

    async boot() {
      running = true;
    },

    async shutdown() {
      running = false;
    },

    // ── Phase 1.5-compat synchronous API ─────────────────────────────────────

    register(manifest: AgentManifest): AgentRecord {
      assertRunning();
      if (store.has(manifest.id)) {
        throw new AgentRegistryError("DUPLICATE_ID", `Agent ${manifest.id} already registered`, manifest.id);
      }
      if (store.size >= maxAgents) {
        throw new AgentRegistryError("REGISTRY_FULL", `Registry is at capacity (${maxAgents} agents)`);
      }
      const record: AgentRecord = Object.freeze({
        id: manifest.id,
        name: manifest.name,
        type: manifest.type,
        state: "REGISTERED",
        capabilities: manifest.capabilities,
        version: manifest.version,
        entrypoint: manifest.entrypoint,
        createdAt: Date.now(),
        lastActiveAt: null,
        errorReason: null,
        schemaVersion: manifest.schemaVersion,
      });
      store.set(manifest.id, record);
      counts.REGISTERED++;
      emit("agent.registry.registered", {
        agentId: record.id,
        name: record.name,
        type: record.type,
        capabilities: record.capabilities,
        registeredAt: record.createdAt,
      });
      return record;
    },

    activate: (id) => {
      const r = transition(id, "ACTIVE");
      emit("agent.lifecycle.started", { agentId: id, name: r.name, status: "ACTIVE" });
      return r;
    },

    pause: (id) => {
      const r = transition(id, "PAUSED");
      emit("agent.lifecycle.suspended", { agentId: id, name: r.name, status: "PAUSED" });
      return r;
    },

    resume: (id) => {
      const r = transition(id, "ACTIVE");
      emit("agent.lifecycle.started", { agentId: id, name: r.name, status: "ACTIVE" });
      return r;
    },

    stop: (id) => {
      const r = transition(id, "STOPPED");
      emit("agent.lifecycle.terminated", { agentId: id, name: r.name, status: "STOPPED" });
      return r;
    },

    error: (id, reason) => {
      const r = transition(id, "ERROR", reason);
      emit("agent.lifecycle.crashed", { agentId: id, name: r.name, status: "ERROR", reason });
      return r;
    },

    getById(id: string): AgentRecord | null {
      return store.get(id) ?? null;
    },

    list(filter?: AgentListFilter): readonly AgentRecord[] {
      let records = [...store.values()];
      if (filter?.state) records = records.filter((r) => r.state === filter.state);
      if (filter?.type) records = records.filter((r) => r.type === filter.type);
      return records;
    },

    getStats(): RegistryStats {
      return { total: store.size, byState: { ...counts } };
    },

    // ── Phase 1.6 async API ───────────────────────────────────────────────────

    async registerAgent(input: AgentInput): Promise<AgentRecord> {
      assertRunning();
      validateInput(input);
      if (store.has(input.id)) {
        throw new AgentRegistryError("DUPLICATE_ID", `Agent ${input.id} already registered`, input.id);
      }
      if (store.size >= maxAgents) {
        throw new AgentRegistryError("REGISTRY_FULL", `Registry is at capacity (${maxAgents} agents)`);
      }
      const record: AgentRecord = Object.freeze({
        id: input.id,
        name: input.name,
        type: input.type,
        state: "REGISTERED",
        capabilities: input.capabilities,
        version: input.version,
        entrypoint: input.entrypoint,
        createdAt: Date.now(),
        lastActiveAt: null,
        errorReason: null,
        schemaVersion: input.schemaVersion ?? 1,
      });
      store.set(input.id, record);
      counts.REGISTERED++;
      emit("agent.registry.registered", {
        agentId: record.id,
        name: record.name,
        type: record.type,
        capabilities: record.capabilities,
        registeredAt: record.createdAt,
      });
      audit("agent.registered", record.id, `Agent ${record.name} registered`);
      return record;
    },

    getAgent(id: string): AgentRecord | undefined {
      return store.get(id);
    },

    listAgents(): readonly AgentRecord[] {
      return [...store.values()];
    },

    async setAgentState(
      id: string,
      state: AgentLifecycleState,
      reason?: string,
    ): Promise<AgentRecord> {
      let record: AgentRecord;
      switch (state) {
        case "ACTIVE": {
          record = transition(id, "ACTIVE");
          emit("agent.lifecycle.started", { agentId: id, name: record.name, status: "ACTIVE" });
          break;
        }
        case "PAUSED": {
          record = transition(id, "PAUSED");
          emit("agent.lifecycle.suspended", { agentId: id, name: record.name, status: "PAUSED" });
          break;
        }
        case "STOPPED": {
          record = transition(id, "STOPPED");
          emit("agent.lifecycle.terminated", { agentId: id, name: record.name, status: "STOPPED" });
          break;
        }
        case "ERROR": {
          record = transition(id, "ERROR", reason);
          emit("agent.lifecycle.crashed", { agentId: id, name: record.name, status: "ERROR", reason });
          break;
        }
        default:
          throw new AgentRegistryError(
            "INVALID_TRANSITION",
            `Cannot set agent to state ${state}`,
            id,
          );
      }
      audit(
        `agent.lifecycle.${state.toLowerCase()}`,
        id,
        reason ?? `Agent ${id} transitioned to ${state}`,
      );
      return record;
    },

    hasCapability(agentId: string, capability: string): boolean {
      const record = store.get(agentId);
      if (!record) return false;
      return record.capabilities.includes(capability);
    },

    async removeAgent(id: string): Promise<void> {
      assertRunning();
      const record = getOrThrow(id);
      counts[record.state]--;
      store.delete(id);
      emit("agent.lifecycle.removed", { agentId: id, name: record.name });
      audit("agent.removed", id, `Agent ${id} removed from registry`);
    },
  };
}
