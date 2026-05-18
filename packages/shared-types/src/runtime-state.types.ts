/**
 * Canonical runtime lifecycle states for the Agent-OS local runtime.
 * Transitions: STOPPED → BOOTING → RUNNING ⇄ DEGRADED → STOPPING → STOPPED
 *              Any state → ERROR (terminal on fatal fault during boot)
 */
export type RuntimeState =
  | "STOPPED"
  | "BOOTING"
  | "RUNNING"
  | "DEGRADED"
  | "STOPPING"
  | "ERROR";

export const RUNTIME_STATES = [
  "STOPPED",
  "BOOTING",
  "RUNNING",
  "DEGRADED",
  "STOPPING",
  "ERROR",
] as const satisfies readonly RuntimeState[];

/** Health of an individual subsystem as reported by runtime-core. */
export type SubsystemStatus = "PENDING" | "HEALTHY" | "DEGRADED" | "FAILED" | "STOPPED";

export interface SubsystemHealth {
  readonly name: string;
  readonly status: SubsystemStatus;
  readonly error?: string;
  readonly initialisedAt?: number; // Unix ms
}

/** Snapshot returned by RuntimeCoreApi.getStatus(). */
export interface RuntimeStatus {
  readonly state: RuntimeState;
  readonly version: string;
  readonly startedAt: number | null; // Unix ms; null when not yet booted
  readonly uptimeMs: number | null;
  readonly subsystems: readonly SubsystemHealth[];
}
