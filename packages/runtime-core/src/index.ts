// Runtime Core is the Phase 1 kernel foundation.

import { createRuntimeEvent } from "@menog-os/event-bus";
import { now } from "@menog-os/shared-types";
import type { RuntimeState } from "@menog-os/shared-types";
import type { EventBusApi } from "@menog-os/event-bus";
import type { AgentRegistryApi, AgentInput, AgentRecord } from "@menog-os/agent-kernel";
import type { PolicyEngineApi, EvaluationRequest, PolicyDecision } from "@menog-os/policy-engine";
import type { LocalStoreApi, AuditLogApi } from "@menog-os/local-store";

export type { RuntimeState };

// ── Shared subsystem health types ─────────────────────────────────────────────

export type SubsystemStatus = "PENDING" | "HEALTHY" | "FAILED" | "STOPPED" | "UNKNOWN";

export interface SubsystemHealth {
  readonly name: string;
  readonly status: SubsystemStatus;
  readonly error?: string;
  readonly initialisedAt?: number;
}

// ── RuntimeError ──────────────────────────────────────────────────────────────

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;

  constructor(code: RuntimeErrorCode, message: string) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
  }
}

export const RuntimeErrorCode = {
  ALREADY_RUNNING: "ALREADY_RUNNING",
  NOT_RUNNING: "NOT_RUNNING",
  BOOT_FAILED: "BOOT_FAILED",
  CRITICAL_SUBSYSTEM_FAILED: "CRITICAL_SUBSYSTEM_FAILED",
} as const;

export type RuntimeErrorCode = (typeof RuntimeErrorCode)[keyof typeof RuntimeErrorCode];

// ── Phase 1.5-compat createRuntime API ───────────────────────────────────────

export interface RuntimeStatus {
  readonly state: RuntimeState;
  readonly version: string;
  readonly startedAt: number | null;
  readonly uptimeMs: number | null;
  readonly subsystems: readonly SubsystemHealth[];
}

export interface SubsystemDescriptor {
  readonly name: string;
  readonly critical: boolean;
  boot(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface RuntimeOptions {
  bus: EventBusApi;
  registry: AgentRegistryApi;
  policyEngine: PolicyEngineApi;
  store: LocalStoreApi;
  auditLog: AuditLogApi;
  version?: string;
}

export interface RuntimeApi {
  readonly name: "runtime-core";
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  getStatus(): RuntimeStatus;
}

export function createRuntime(options: RuntimeOptions): RuntimeApi {
  const { bus, registry, policyEngine, store, auditLog, version = "0.1.0" } = options;
  let state: RuntimeState = "stopped";
  let startedAt: number | null = null;
  const subsystemHealth = new Map<string, SubsystemHealth>();

  const subsystems: SubsystemDescriptor[] = [auditLog, policyEngine, store, registry];

  function setHealth(name: string, status: SubsystemHealth["status"], error?: string): void {
    subsystemHealth.set(name, {
      name,
      status,
      ...(error !== undefined ? { error } : {}),
      ...(status === "HEALTHY" ? { initialisedAt: now() } : {}),
    });
  }

  function emitStateChange(to: RuntimeState): void {
    bus.publish(createRuntimeEvent({
      type: "runtime.lifecycle.state_changed",
      source: "runtime-core",
      priority: "high",
      payload: { state: to, timestamp: now() },
    })).catch(() => {});
  }

  return {
    name: "runtime-core",

    async boot(): Promise<void> {
      if (state === "running" || state === "degraded") {
        throw new RuntimeError("ALREADY_RUNNING", "Runtime is already running");
      }

      state = "booting";
      let hadNonCriticalFailure = false;

      for (const subsystem of subsystems) {
        setHealth(subsystem.name, "PENDING");
        try {
          await subsystem.boot();
          setHealth(subsystem.name, "HEALTHY");
        } catch (err) {
          setHealth(subsystem.name, "FAILED", String(err));
          if (subsystem.critical) {
            state = "stopped";
            throw new RuntimeError(
              "CRITICAL_SUBSYSTEM_FAILED",
              `Critical subsystem '${subsystem.name}' failed to boot: ${String(err)}`,
            );
          }
          hadNonCriticalFailure = true;
        }
      }

      state = hadNonCriticalFailure ? "degraded" : "running";
      startedAt = now();
      emitStateChange(state);
    },

    async shutdown(): Promise<void> {
      if (state === "stopped") return;

      state = "stopping";

      for (const subsystem of [...subsystems].reverse()) {
        try {
          await subsystem.shutdown();
          setHealth(subsystem.name, "STOPPED");
        } catch {
          // shutdown errors silenced — best effort
        }
      }

      state = "stopped";
      startedAt = null;
    },

    getStatus(): RuntimeStatus {
      const ts = now();
      return {
        state,
        version,
        startedAt,
        uptimeMs: startedAt !== null ? ts - startedAt : null,
        subsystems: [...subsystemHealth.values()],
      };
    },
  };
}

// ── Phase 1.7 MenogOSRuntime API ─────────────────────────────────────────────

export interface MenogOSRuntimeOptions {
  eventBus: EventBusApi;
  localStore: LocalStoreApi;
  policyEngine: PolicyEngineApi;
  agentRegistry: AgentRegistryApi;
  version?: string;
}

export interface MenogOSStatus {
  readonly state: RuntimeState;
  readonly version: string;
  readonly startedAt: number | null;
  readonly uptimeMs: number | null;
  readonly agentCount: number;
  readonly eventCount: number;
  readonly subsystems: readonly SubsystemHealth[];
}

export interface RuntimeHealth {
  readonly overall: "HEALTHY" | "DEGRADED" | "FAILED" | "STOPPED" | "UNKNOWN";
  readonly subsystems: readonly SubsystemHealth[];
}

export interface MenogOSRuntimeApi {
  readonly name: "runtime-core";
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  getStatus(): MenogOSStatus;
  getState(): RuntimeState;
  getHealth(): RuntimeHealth;
  registerAgent(input: AgentInput): Promise<AgentRecord>;
  evaluatePolicy(request: EvaluationRequest): PolicyDecision;
}

export function createMenogOSRuntime(options: MenogOSRuntimeOptions): MenogOSRuntimeApi {
  const { eventBus, localStore, policyEngine, agentRegistry, version = "0.1.0" } = options;

  let state: RuntimeState = "stopped";
  let startedAt: number | null = null;
  const health = new Map<string, SubsystemHealth>();

  // Ordered boot sequence — EventBus has no boot() so it is omitted from steps.
  const bootOrder: Array<{ name: string; boot(): Promise<void>; shutdown(): Promise<void> }> = [
    localStore,
    policyEngine,
    agentRegistry,
  ];

  function setHealth(name: string, status: SubsystemStatus, error?: string): void {
    health.set(name, {
      name,
      status,
      ...(error !== undefined ? { error } : {}),
      ...(status === "HEALTHY" ? { initialisedAt: now() } : {}),
    });
  }

  function emit(type: string, payload: unknown): void {
    eventBus.publish(createRuntimeEvent({
      type,
      source: "runtime-core",
      priority: "high",
      payload,
    })).catch(() => {});
  }

  function overallHealth(): RuntimeHealth["overall"] {
    if (state === "stopped" || state === "stopping") return "STOPPED";
    const statuses = [...health.values()].map((h) => h.status);
    if (statuses.some((s) => s === "FAILED")) return "FAILED";
    if (statuses.some((s) => s === "UNKNOWN" || s === "PENDING")) return "UNKNOWN";
    if (state === "degraded") return "DEGRADED";
    if (statuses.every((s) => s === "HEALTHY")) return "HEALTHY";
    return "DEGRADED";
  }

  return {
    name: "runtime-core",

    async boot(): Promise<void> {
      if (state === "running" || state === "degraded" || state === "booting") {
        throw new RuntimeError("ALREADY_RUNNING", "Runtime is already running");
      }

      // Step 1: set state booting
      state = "booting";
      emit("runtime.lifecycle.state_changed", { state: "booting", timestamp: now() });

      // Steps 2-5: boot subsystems in order; any failure → error state
      for (const subsystem of bootOrder) {
        setHealth(subsystem.name, "PENDING");
        try {
          await subsystem.boot();
          setHealth(subsystem.name, "HEALTHY");
        } catch (err) {
          setHealth(subsystem.name, "FAILED", String(err));
          state = "error";
          emit("runtime.lifecycle.state_changed", { state: "error", timestamp: now() });
          throw new RuntimeError(
            "BOOT_FAILED",
            `Subsystem '${subsystem.name}' failed to boot: ${String(err)}`,
          );
        }
      }

      // Step 6: emit boot event
      emit("runtime.lifecycle.boot", { version, timestamp: now() });

      // Step 7: set state running
      state = "running";
      startedAt = now();

      // Step 8: emit ready event
      emit("runtime.lifecycle.ready", { version, timestamp: now() });
      emit("runtime.lifecycle.state_changed", { state: "running", timestamp: now() });
    },

    async shutdown(): Promise<void> {
      if (state === "stopped") return;

      // Step 1: set stopping
      state = "stopping";

      // Step 2: emit shutdown event
      emit("runtime.lifecycle.stopping", { timestamp: now() });
      emit("runtime.lifecycle.state_changed", { state: "stopping", timestamp: now() });

      // Step 3: close subsystems in reverse order
      for (const subsystem of [...bootOrder].reverse()) {
        try {
          await subsystem.shutdown();
          setHealth(subsystem.name, "STOPPED");
        } catch {
          // best effort
        }
      }

      // Step 4: set stopped
      state = "stopped";
      startedAt = null;
      emit("runtime.lifecycle.state_changed", { state: "stopped", timestamp: now() });
    },

    getStatus(): MenogOSStatus {
      const ts = now();
      return {
        state,
        version,
        startedAt,
        uptimeMs: startedAt !== null ? ts - startedAt : null,
        agentCount: agentRegistry.getStats().total,
        eventCount: eventBus.getRecentEvents().length,
        subsystems: [...health.values()],
      };
    },

    getState(): RuntimeState {
      return state;
    },

    getHealth(): RuntimeHealth {
      return {
        overall: overallHealth(),
        subsystems: [...health.values()],
      };
    },

    registerAgent(input: AgentInput): Promise<AgentRecord> {
      if (state !== "running" && state !== "degraded") {
        return Promise.reject(new RuntimeError("NOT_RUNNING", "Runtime is not running"));
      }
      return agentRegistry.registerAgent(input);
    },

    evaluatePolicy(request: EvaluationRequest): PolicyDecision {
      if (state !== "running" && state !== "degraded") {
        throw new RuntimeError("NOT_RUNNING", "Runtime is not running");
      }
      return policyEngine.evaluate(request);
    },
  };
}
