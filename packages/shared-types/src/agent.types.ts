import type { AgentId } from "./ids.types.ts";

/** Classification of an agent by its intended role. */
export type AgentType = "task" | "assistant" | "monitor" | "system";

/** Lifecycle state of an agent tracked by the agent registry. */
export type AgentLifecycleState =
  | "REGISTERED"
  | "ACTIVE"
  | "PAUSED"
  | "STOPPED"
  | "ERROR";

/**
 * Immutable snapshot of a registered agent.
 * Returned by AgentRegistryApi — always deeply frozen.
 */
export interface AgentRecord {
  readonly id: AgentId;
  readonly name: string;
  readonly type: AgentType;
  readonly state: AgentLifecycleState;
  readonly capabilities: readonly string[]; // declared; enforcement is policy-engine's job
  readonly version: string;
  readonly entrypoint: string; // used by agent-kernel Phase 2 to load the worker
  readonly createdAt: number; // Unix ms
  readonly lastActiveAt: number | null; // Unix ms; null until first ACTIVE transition
  readonly errorReason: string | null; // populated on ERROR transitions
  readonly schemaVersion: number;
}

/**
 * Input manifest supplied when registering a new agent.
 * Validated by Zod at the API boundary before reaching the registry.
 */
export interface AgentManifest {
  readonly id: AgentId;
  readonly name: string;
  readonly type: AgentType;
  readonly version: string;
  readonly entrypoint: string;
  readonly capabilities: readonly string[];
  readonly schemaVersion: number;
}
