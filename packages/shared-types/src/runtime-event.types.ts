import type { EventId } from "./ids.types.ts";

/**
 * Typed envelope for every event flowing through the Agent-OS event bus.
 * Topics follow the convention: <module>.<entity>.<verb>
 * e.g. "runtime.lifecycle.ready", "agent.lifecycle.started"
 */
export interface RuntimeEvent<TPayload = unknown> {
  readonly id: EventId;
  readonly topic: string;
  readonly source: string; // emitting component name
  readonly target?: string; // optional addressed recipient
  readonly correlationId?: string;
  readonly priority: number; // 1–10; higher = delivered first
  readonly timestamp: number; // Unix ms, set by event-bus at publish time
  readonly persist: boolean; // forward to local-store?
  readonly payload: Readonly<TPayload>;
  readonly schemaVersion: number;
}

/** All Phase 1 event topics emitted by the local runtime. */
export const RuntimeTopics = {
  // Runtime lifecycle
  RUNTIME_BOOTING: "runtime.lifecycle.booting",
  RUNTIME_READY: "runtime.lifecycle.ready",
  RUNTIME_DEGRADED: "runtime.lifecycle.degraded",
  RUNTIME_STOPPING: "runtime.lifecycle.stopping",
  RUNTIME_STOPPED: "runtime.lifecycle.stopped",
  RUNTIME_ERROR: "runtime.lifecycle.error",
  SUBSYSTEM_INITIALISED: "runtime.subsystem.initialised",
  SUBSYSTEM_FAILED: "runtime.subsystem.failed",
  SUBSYSTEM_STOPPED: "runtime.subsystem.stopped",

  // Agent lifecycle
  AGENT_REGISTERED: "agent.registry.registered",
  AGENT_STARTED: "agent.lifecycle.started",
  AGENT_SUSPENDED: "agent.lifecycle.suspended",
  AGENT_TERMINATED: "agent.lifecycle.terminated",
  AGENT_CRASHED: "agent.lifecycle.crashed",

  // Policy decisions
  POLICY_ALLOWED: "policy.decision.allowed",
  POLICY_DENIED: "policy.decision.denied",
  POLICY_APPROVAL_REQUIRED: "policy.decision.approval_required",

  // Skill requests
  SKILL_RECEIVED: "skill.request.received",
  SKILL_COMPLETED: "skill.request.completed",
  SKILL_FAILED: "skill.request.failed",

  // System errors
  SYSTEM_ERROR_UNHANDLED: "system.error.unhandled",
  SYSTEM_ERROR_SUBSYSTEM: "system.error.subsystem",

  // Audit
  AUDIT_APPENDED: "audit.record.appended",
  AUDIT_FLUSHED: "audit.record.flushed",
} as const;

export type RuntimeTopic = (typeof RuntimeTopics)[keyof typeof RuntimeTopics];
