// ── Types ─────────────────────────────────────────────────────────────────────

export type InferenceSpanStatus = "completed" | "failed" | "in_progress";

export interface InferenceSpan {
  readonly correlationId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly startedAt: number;
  readonly completedAt: number | null;
  readonly durationMs: number | null;
  readonly status: InferenceSpanStatus;
  readonly provider: string | null;
  readonly taskType: string | null;
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly success: boolean | null;
  readonly failReason: string | null;
}

export interface TimelineEvent {
  readonly id: string;
  readonly type: string;
  readonly timestamp: number;
  readonly correlationId: string;
  readonly source: string;
  readonly payload: Record<string, unknown>;
}

export interface InferenceTimeline {
  readonly totalSpans: number;
  readonly completedSpans: number;
  readonly failedSpans: number;
  readonly inProgressSpans: number;
  readonly avgDurationMs: number;
  readonly p95DurationMs: number;
  readonly spans: readonly InferenceSpan[];
}

// ── Builder ───────────────────────────────────────────────────────────────────

const PROMPT_STARTED = "agent.prompt.started";
const PROMPT_COMPLETED = "agent.prompt.completed";

export function buildInferenceTimeline(events: TimelineEvent[]): InferenceTimeline {
  // Group start/complete events by correlationId
  const spanMap = new Map<string, Partial<InferenceSpan> & { correlationId: string }>();

  for (const ev of events) {
    if (ev.type !== PROMPT_STARTED && ev.type !== PROMPT_COMPLETED) continue;

    const cid = ev.correlationId;
    if (!cid) continue;

    if (!spanMap.has(cid)) {
      spanMap.set(cid, { correlationId: cid });
    }

    const span = spanMap.get(cid)!;

    if (ev.type === PROMPT_STARTED) {
      span.startedAt = ev.timestamp;
      span.sessionId = (ev.payload["sessionId"] as string | undefined) ?? "";
      span.agentId = (ev.payload["agentId"] as string | undefined) ?? "";
      span.taskType = (ev.payload["taskType"] as string | undefined) ?? null;
    }

    if (ev.type === PROMPT_COMPLETED) {
      span.completedAt = ev.timestamp;
      span.provider = (ev.payload["provider"] as string | undefined) ?? null;
      span.promptTokens = (ev.payload["promptTokens"] as number | undefined) ?? null;
      span.completionTokens = (ev.payload["completionTokens"] as number | undefined) ?? null;
      span.success = (ev.payload["success"] as boolean | undefined) ?? null;
      span.failReason = (ev.payload["reason"] as string | undefined) ?? null;
      span.durationMs = (ev.payload["durationMs"] as number | undefined) ?? null;
    }
  }

  const spans: InferenceSpan[] = [];
  for (const partial of spanMap.values()) {
    const startedAt = partial.startedAt ?? 0;
    const completedAt = partial.completedAt ?? null;
    const hasCompleted = completedAt !== null;
    const success = partial.success ?? null;

    let status: InferenceSpanStatus = "in_progress";
    if (hasCompleted) {
      status = success === false ? "failed" : "completed";
    }

    const durationMs = partial.durationMs ?? (hasCompleted && startedAt ? completedAt! - startedAt : null);

    spans.push({
      correlationId: partial.correlationId,
      sessionId: partial.sessionId ?? "",
      agentId: partial.agentId ?? "",
      startedAt,
      completedAt,
      durationMs,
      status,
      provider: partial.provider ?? null,
      taskType: partial.taskType ?? null,
      promptTokens: partial.promptTokens ?? null,
      completionTokens: partial.completionTokens ?? null,
      success,
      failReason: partial.failReason ?? null,
    });
  }

  // Sort newest-first
  spans.sort((a, b) => b.startedAt - a.startedAt);

  const completed = spans.filter((s) => s.status === "completed");
  const failed = spans.filter((s) => s.status === "failed");
  const inProgress = spans.filter((s) => s.status === "in_progress");

  const durations = completed
    .map((s) => s.durationMs)
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b);

  const avgDurationMs = durations.length > 0
    ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length)
    : 0;

  const p95DurationMs = durations.length > 0
    ? durations[Math.floor(durations.length * 0.95)] ?? durations[durations.length - 1]!
    : 0;

  return {
    totalSpans: spans.length,
    completedSpans: completed.length,
    failedSpans: failed.length,
    inProgressSpans: inProgress.length,
    avgDurationMs,
    p95DurationMs,
    spans,
  };
}
