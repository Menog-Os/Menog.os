// AI Runtime Observability — aggregate snapshot builder.
// Pure data transformation layer; no side effects, no external calls.
// Designed for daemon routes to call and serialise as JSON.

export { buildModelHealthSummary } from "./model-health-panel/index.ts";
export type { ModelHealthSummary, ModelHealthRow } from "./model-health-panel/index.ts";

export { buildInferenceTimeline } from "./inference-timeline/index.ts";
export type { InferenceTimeline, InferenceSpan, InferenceSpanStatus, TimelineEvent } from "./inference-timeline/index.ts";

export { buildDecisionGraph } from "./runtime-decision-graph/index.ts";
export type { DecisionGraph, DecisionFlowRow, DecisionRecord, DecisionVerdict } from "./runtime-decision-graph/index.ts";

export { buildAgentMonitor } from "./live-agent-monitor/index.ts";
export type {
  AgentMonitorSummary,
  AgentMonitorEntry,
  AgentRecord,
  SessionRecord,
  EventRecord,
} from "./live-agent-monitor/index.ts";

// ── RuntimeSnapshot ───────────────────────────────────────────────────────────

import type { ModelHealthSummary } from "./model-health-panel/index.ts";
import type { InferenceTimeline, TimelineEvent } from "./inference-timeline/index.ts";
import type { DecisionGraph, DecisionRecord } from "./runtime-decision-graph/index.ts";
import type { AgentMonitorSummary, AgentRecord, SessionRecord, EventRecord } from "./live-agent-monitor/index.ts";

import { buildModelHealthSummary } from "./model-health-panel/index.ts";
import { buildInferenceTimeline } from "./inference-timeline/index.ts";
import { buildDecisionGraph } from "./runtime-decision-graph/index.ts";
import { buildAgentMonitor } from "./live-agent-monitor/index.ts";

export interface TtsSnapshotRow {
  readonly health: string;
  readonly synthesisCount: number;
  readonly failureCount: number;
  readonly cacheHitRate: number;
  readonly cacheSize: number;
  readonly voiceCount: number;
  readonly totalDurationMs: number;
}

export interface GpuSnapshotRow {
  readonly backend: string;
  readonly kernelCount: number;
  readonly fallbackCount: number;
  readonly fallbackRate: number;
  readonly totalComputeMs: number;
  readonly schedulerQueued: number;
  readonly schedulerRunning: number;
  readonly schedulerCompleted: number;
  readonly schedulerFailed: number;
}

export interface MemorySnapshotRow {
  readonly totalEntries: number;
  readonly totalTokens: number;
  readonly agentCount: number;
  readonly writeCount: number;
  readonly retrievalCount: number;
  readonly avgRetrievalMs: number;
  readonly cacheHitRate: number;
}

export interface ModelRegistryEntry {
  readonly manifest: { id: string; displayName: string; backend: string; available: boolean; memoryRequirementMb: number };
  readonly health: { status: string; inferenceCount: number; loadedAt: number | null; failReason: string | null } | null;
  readonly status: string;
}

export interface RuntimeSnapshot {
  readonly snapshotAt: number;
  readonly modelHealth: ModelHealthSummary;
  readonly inferenceTimeline: InferenceTimeline;
  readonly decisionGraph: DecisionGraph;
  readonly agentMonitor: AgentMonitorSummary;
  readonly tts: TtsSnapshotRow | null;
  readonly gpu: GpuSnapshotRow | null;
  readonly memory: MemorySnapshotRow | null;
}

export interface RuntimeSnapshotInput {
  readonly modelEntries: ModelRegistryEntry[];
  readonly committedMemoryMb: number;
  readonly events: EventRecord[];
  readonly decisions: DecisionRecord[];
  readonly agents: AgentRecord[];
  readonly sessions: SessionRecord[];
  readonly tts: TtsSnapshotRow | null;
  readonly gpu: GpuSnapshotRow | null;
  readonly memory: MemorySnapshotRow | null;
}

export function buildRuntimeSnapshot(input: RuntimeSnapshotInput): RuntimeSnapshot {
  const timelineEvents: TimelineEvent[] = input.events.map((ev) => ({
    id: ev.id,
    type: ev.type,
    timestamp: ev.timestamp,
    correlationId: ev.correlationId,
    source: ev.source,
    payload: ev.payload,
  }));

  return {
    snapshotAt: Date.now(),
    modelHealth: buildModelHealthSummary(input.modelEntries as Parameters<typeof buildModelHealthSummary>[0], input.committedMemoryMb),
    inferenceTimeline: buildInferenceTimeline(timelineEvents),
    decisionGraph: buildDecisionGraph(input.decisions),
    agentMonitor: buildAgentMonitor(input.agents, input.sessions, input.events),
    tts: input.tts,
    gpu: input.gpu,
    memory: input.memory,
  };
}
