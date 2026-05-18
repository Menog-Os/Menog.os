import { useState, useEffect, useCallback } from "react";
import {
  fetchObservatorySnapshot,
  fetchInferenceTimeline,
} from "../api.ts";
import type {
  RuntimeSnapshot,
  ModelHealthRow,
  InferenceSpan,
  DecisionFlowRow,
  AgentMonitorEntry,
  InferenceTimeline,
} from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const c = {
  section: {
    marginBottom: "28px",
  } as React.CSSProperties,
  title: {
    fontSize: "13px",
    fontWeight: 600,
    color: "#94a3b8",
    textTransform: "uppercase" as const,
    letterSpacing: "0.08em",
    marginBottom: "12px",
  } as React.CSSProperties,
  card: {
    background: "#1a1d27",
    border: "1px solid #2d3148",
    borderRadius: "8px",
    padding: "16px",
    marginBottom: "10px",
  } as React.CSSProperties,
  grid2: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "10px",
  } as React.CSSProperties,
  grid4: {
    display: "grid",
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: "10px",
    marginBottom: "16px",
  } as React.CSSProperties,
  stat: {
    background: "#1a1d27",
    border: "1px solid #2d3148",
    borderRadius: "8px",
    padding: "14px 16px",
    display: "flex",
    flexDirection: "column" as const,
    gap: "4px",
  } as React.CSSProperties,
  statLabel: { fontSize: "11px", color: "#64748b", textTransform: "uppercase" as const, letterSpacing: "0.06em" },
  statValue: { fontSize: "22px", fontWeight: 700, color: "#e2e8f0" },
  row: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "8px 0",
    borderBottom: "1px solid #1e2235",
  } as React.CSSProperties,
  badge: (color: string) => ({
    display: "inline-block",
    padding: "2px 8px",
    borderRadius: "4px",
    fontSize: "11px",
    fontWeight: 600,
    background: color + "22",
    color: color,
  }) as React.CSSProperties,
  btn: {
    background: "#312e81",
    color: "#c7d2fe",
    border: "none",
    borderRadius: "6px",
    padding: "6px 14px",
    fontSize: "12px",
    cursor: "pointer",
    fontWeight: 500,
  } as React.CSSProperties,
  err: { color: "#f87171", fontSize: "13px" } as React.CSSProperties,
  mono: { fontFamily: "monospace", fontSize: "12px", color: "#94a3b8" } as React.CSSProperties,
};

function statusColor(s: string): string {
  if (s === "loaded" || s === "HEALTHY" || s === "ALLOW" || s === "completed" || s === "ACTIVE") return "#34d399";
  if (s === "failed" || s === "UNAVAILABLE" || s === "DENY" || s === "ERROR") return "#f87171";
  if (s === "loading" || s === "DEGRADED" || s === "REQUIRE_USER_APPROVAL" || s === "in_progress") return "#fbbf24";
  return "#64748b";
}

function ago(ts: number | null): string {
  if (!ts) return "—";
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

function ms(n: number | null): string {
  if (n === null) return "—";
  if (n < 1000) return `${n}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

// ── Model Health Panel ────────────────────────────────────────────────────────

function ModelHealthPanel({ data }: { data: RuntimeSnapshot["modelHealth"] }) {
  const loaded = data.models.filter((m) => m.status === "loaded");
  const unavailable = data.models.filter((m) => !m.available);

  return (
    <section style={c.section}>
      <div style={c.title}>Model Health</div>
      <div style={c.grid4}>
        <div style={c.stat}>
          <span style={c.statLabel}>Total Models</span>
          <span style={c.statValue}>{data.totalModels}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Loaded</span>
          <span style={{ ...c.statValue, color: loaded.length > 0 ? "#34d399" : "#64748b" }}>
            {data.loadedCount}
          </span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Failed</span>
          <span style={{ ...c.statValue, color: data.failedCount > 0 ? "#f87171" : "#64748b" }}>
            {data.failedCount}
          </span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Committed RAM</span>
          <span style={c.statValue}>{data.totalCommittedMemoryMb.toLocaleString()} MB</span>
        </div>
      </div>

      {data.models.filter((m) => m.available).map((m) => (
        <ModelRow key={`${m.id}-${m.backend}`} model={m} />
      ))}

      {unavailable.length > 0 && (
        <details style={{ marginTop: "8px" }}>
          <summary style={{ fontSize: "12px", color: "#475569", cursor: "pointer" }}>
            {unavailable.length} placeholder model(s) not yet available
          </summary>
          {unavailable.map((m) => (
            <ModelRow key={`${m.id}-${m.backend}`} model={m} />
          ))}
        </details>
      )}
    </section>
  );
}

function ModelRow({ model: m }: { model: ModelHealthRow }) {
  return (
    <div style={c.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
        <div>
          <span style={{ fontWeight: 600, fontSize: "14px", color: "#e2e8f0" }}>{m.displayName}</span>
          <span style={{ ...c.mono, marginLeft: "10px" }}>{m.backend} · {m.quantization}</span>
        </div>
        <span style={c.badge(statusColor(m.status))}>{m.status}</span>
      </div>
      <div style={{ display: "flex", gap: "20px", fontSize: "12px", color: "#64748b" }}>
        <span>{m.memoryRequirementMb.toLocaleString()} MB req</span>
        <span>{(m.contextLimit / 1000).toFixed(0)}K ctx</span>
        <span>{m.inferenceCount} inferences</span>
        {m.loadedAt && <span>loaded {ago(m.loadedAt)}</span>}
        {m.failReason && <span style={{ color: "#f87171" }}>✗ {m.failReason}</span>}
      </div>
    </div>
  );
}

// ── Inference Timeline ────────────────────────────────────────────────────────

function InferenceTimelinePanel({ data }: { data: RuntimeSnapshot["inferenceTimeline"] }) {
  return (
    <section style={c.section}>
      <div style={c.title}>Inference Timeline</div>
      <div style={c.grid4}>
        <div style={c.stat}>
          <span style={c.statLabel}>Total Spans</span>
          <span style={c.statValue}>{data.totalSpans}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Completed</span>
          <span style={{ ...c.statValue, color: "#34d399" }}>{data.completedSpans}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Failed</span>
          <span style={{ ...c.statValue, color: data.failedSpans > 0 ? "#f87171" : "#64748b" }}>
            {data.failedSpans}
          </span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Avg / P95</span>
          <span style={{ ...c.statValue, fontSize: "16px" }}>
            {ms(data.avgDurationMs)} / {ms(data.p95DurationMs)}
          </span>
        </div>
      </div>

      {data.spans.length === 0 ? (
        <div style={{ color: "#475569", fontSize: "13px" }}>No inference spans recorded yet.</div>
      ) : (
        <div>
          {data.spans.slice(0, 20).map((span) => (
            <SpanRow key={span.correlationId} span={span} />
          ))}
        </div>
      )}
    </section>
  );
}

function SpanRow({ span: s }: { span: InferenceSpan }) {
  const barWidth = s.durationMs !== null
    ? Math.min(100, (s.durationMs / 5000) * 100)
    : 0;

  return (
    <div style={{ ...c.card, padding: "10px 16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
        <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
          <span style={c.badge(statusColor(s.status))}>{s.status}</span>
          <span style={{ ...c.mono }}>{s.agentId || "—"}</span>
          {s.taskType && <span style={{ fontSize: "11px", color: "#475569" }}>{s.taskType}</span>}
        </div>
        <div style={{ display: "flex", gap: "12px", fontSize: "12px", color: "#64748b" }}>
          {s.provider && <span>{s.provider}</span>}
          <span>{ms(s.durationMs)}</span>
          <span>{ago(s.startedAt)}</span>
        </div>
      </div>
      {s.durationMs !== null && (
        <div style={{ height: "3px", background: "#1e2235", borderRadius: "2px" }}>
          <div style={{ width: `${barWidth}%`, height: "100%", background: statusColor(s.status), borderRadius: "2px", transition: "width 0.3s" }} />
        </div>
      )}
      {s.failReason && (
        <div style={{ fontSize: "11px", color: "#f87171", marginTop: "4px" }}>{s.failReason}</div>
      )}
    </div>
  );
}

// ── Decision Graph ────────────────────────────────────────────────────────────

function DecisionGraphPanel({ data }: { data: RuntimeSnapshot["decisionGraph"] }) {
  const pct = (n: number) => data.totalDecisions > 0 ? `${Math.round((n / data.totalDecisions) * 100)}%` : "0%";

  return (
    <section style={c.section}>
      <div style={c.title}>Policy Decision Graph</div>
      <div style={c.grid4}>
        <div style={c.stat}>
          <span style={c.statLabel}>Total Decisions</span>
          <span style={c.statValue}>{data.totalDecisions}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Allowed</span>
          <span style={{ ...c.statValue, color: "#34d399" }}>{data.allowCount} <span style={{ fontSize: "13px", fontWeight: 400, color: "#64748b" }}>({pct(data.allowCount)})</span></span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Denied</span>
          <span style={{ ...c.statValue, color: data.denyCount > 0 ? "#f87171" : "#64748b" }}>{data.denyCount} <span style={{ fontSize: "13px", fontWeight: 400, color: "#64748b" }}>({pct(data.denyCount)})</span></span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Needs Approval</span>
          <span style={{ ...c.statValue, color: data.approvalCount > 0 ? "#fbbf24" : "#64748b" }}>{data.approvalCount}</span>
        </div>
      </div>

      {data.byCapability.length > 0 && (
        <>
          <div style={{ ...c.title, marginTop: "12px" }}>By Capability</div>
          {data.byCapability.slice(0, 10).map((row) => (
            <CapabilityRow key={row.capability} row={row} />
          ))}
        </>
      )}

      {data.recentDenials.length > 0 && (
        <>
          <div style={{ ...c.title, marginTop: "16px" }}>Recent Denials</div>
          {(data.recentDenials as Array<{ id: string; capability: string; agentId: string; reason: string; timestamp: number }>)
            .slice(0, 5)
            .map((d) => (
              <div key={d.id} style={{ ...c.card, padding: "8px 12px", fontSize: "12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#f87171" }}>{d.capability}</span>
                  <span style={{ color: "#475569" }}>{ago(d.timestamp)}</span>
                </div>
                <div style={{ color: "#64748b", marginTop: "2px" }}>{d.agentId} — {d.reason}</div>
              </div>
            ))}
        </>
      )}
    </section>
  );
}

function CapabilityRow({ row }: { row: DecisionFlowRow }) {
  const denyWidth = row.totalCount > 0 ? (row.denyCount / row.totalCount) * 100 : 0;

  return (
    <div style={{ ...c.card, padding: "10px 16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
        <span style={{ ...c.mono, color: "#c7d2fe" }}>{row.capability}</span>
        <div style={{ display: "flex", gap: "10px", fontSize: "12px" }}>
          <span style={{ color: "#34d399" }}>{row.allowCount} allow</span>
          <span style={{ color: "#f87171" }}>{row.denyCount} deny</span>
          {row.approvalCount > 0 && <span style={{ color: "#fbbf24" }}>{row.approvalCount} approval</span>}
        </div>
      </div>
      <div style={{ height: "4px", background: "#1e2235", borderRadius: "2px" }}>
        <div style={{ width: `${denyWidth}%`, height: "100%", background: "#f87171", borderRadius: "2px" }} />
      </div>
    </div>
  );
}

// ── Live Agent Monitor ────────────────────────────────────────────────────────

function LiveAgentMonitor({ data }: { data: RuntimeSnapshot["agentMonitor"] }) {
  return (
    <section style={c.section}>
      <div style={c.title}>Live Agent Monitor</div>
      <div style={c.grid4}>
        <div style={c.stat}>
          <span style={c.statLabel}>Total Agents</span>
          <span style={c.statValue}>{data.totalAgents}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Active</span>
          <span style={{ ...c.statValue, color: "#34d399" }}>{data.activeAgents}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Idle</span>
          <span style={{ ...c.statValue, color: "#fbbf24" }}>{data.idleAgents}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Active Sessions</span>
          <span style={c.statValue}>{data.totalActiveSessions}</span>
        </div>
      </div>

      {data.agents.length === 0 ? (
        <div style={{ color: "#475569", fontSize: "13px" }}>No agents registered.</div>
      ) : (
        data.agents.map((a) => <AgentRow key={a.id} agent={a} />)
      )}
    </section>
  );
}

function AgentRow({ agent: a }: { agent: AgentMonitorEntry }) {
  const stateColor = statusColor(a.state);
  const idleColor = a.isIdle ? "#fbbf24" : stateColor;

  return (
    <div style={c.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
        <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
          <span style={{ fontWeight: 600, color: "#e2e8f0" }}>{a.name}</span>
          <span style={{ ...c.mono, fontSize: "11px" }}>{a.type}</span>
          <span style={c.badge(idleColor)}>{a.isIdle ? "idle" : a.state}</span>
        </div>
        <span style={{ fontSize: "12px", color: "#475569" }}>last active {ago(a.lastActiveAt)}</span>
      </div>
      <div style={{ display: "flex", gap: "20px", fontSize: "12px", color: "#64748b" }}>
        <span>{a.activeSessions} active sessions</span>
        <span>{a.totalPrompts} prompts</span>
        <span>{a.totalSkills} skills</span>
        {a.recentEventTypes.length > 0 && (
          <span style={c.mono}>{a.recentEventTypes.slice(-3).join(" · ")}</span>
        )}
      </div>
    </div>
  );
}

// ── System State Row (TTS / GPU / Memory) ─────────────────────────────────────

function SystemStateRow({ snapshot }: { snapshot: RuntimeSnapshot }) {
  return (
    <section style={c.section}>
      <div style={c.title}>Subsystem State</div>
      <div style={c.grid2}>
        {/* TTS */}
        <div style={c.card}>
          <div style={{ fontWeight: 600, marginBottom: "8px", fontSize: "13px", color: "#a5b4fc" }}>TTS Runtime</div>
          {snapshot.tts ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "#94a3b8" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Health</span>
                <span style={{ color: statusColor(snapshot.tts.health) }}>{snapshot.tts.health}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Syntheses / Failures</span>
                <span>{snapshot.tts.synthesisCount} / {snapshot.tts.failureCount}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Cache hit rate</span>
                <span>{(snapshot.tts.cacheHitRate * 100).toFixed(1)}%</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Voices available</span>
                <span>{snapshot.tts.voiceCount}</span>
              </div>
            </div>
          ) : (
            <span style={{ fontSize: "12px", color: "#475569" }}>Not configured</span>
          )}
        </div>

        {/* GPU */}
        <div style={c.card}>
          <div style={{ fontWeight: 600, marginBottom: "8px", fontSize: "13px", color: "#a5b4fc" }}>GPU Runtime</div>
          {snapshot.gpu ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "#94a3b8" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Backend</span>
                <span style={{ color: snapshot.gpu.backend === "webgpu" ? "#34d399" : "#fbbf24" }}>
                  {snapshot.gpu.backend}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Kernels / Fallbacks</span>
                <span>{snapshot.gpu.kernelCount} / {snapshot.gpu.fallbackCount}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Total compute</span>
                <span>{ms(snapshot.gpu.totalComputeMs)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Scheduler (Q/R/C/F)</span>
                <span style={c.mono}>
                  {snapshot.gpu.schedulerQueued}/{snapshot.gpu.schedulerRunning}/{snapshot.gpu.schedulerCompleted}/{snapshot.gpu.schedulerFailed}
                </span>
              </div>
            </div>
          ) : (
            <span style={{ fontSize: "12px", color: "#475569" }}>Not configured</span>
          )}
        </div>

        {/* Memory */}
        <div style={c.card}>
          <div style={{ fontWeight: 600, marginBottom: "8px", fontSize: "13px", color: "#a5b4fc" }}>Context Memory</div>
          {snapshot.memory ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "#94a3b8" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Entries / Tokens</span>
                <span>{snapshot.memory.totalEntries.toLocaleString()} / {snapshot.memory.totalTokens.toLocaleString()}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Agents tracked</span>
                <span>{snapshot.memory.agentCount}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Writes / Retrievals</span>
                <span>{snapshot.memory.writeCount} / {snapshot.memory.retrievalCount}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Avg retrieval</span>
                <span>{ms(snapshot.memory.avgRetrievalMs)}</span>
              </div>
            </div>
          ) : (
            <span style={{ fontSize: "12px", color: "#475569" }}>Not configured</span>
          )}
        </div>

        {/* Runtime summary */}
        <div style={c.card}>
          <div style={{ fontWeight: 600, marginBottom: "8px", fontSize: "13px", color: "#a5b4fc" }}>Inference Summary</div>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "#94a3b8" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Total spans</span>
              <span>{snapshot.inferenceTimeline.totalSpans}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>In-progress</span>
              <span style={{ color: snapshot.inferenceTimeline.inProgressSpans > 0 ? "#fbbf24" : "#64748b" }}>
                {snapshot.inferenceTimeline.inProgressSpans}
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Avg latency</span>
              <span>{ms(snapshot.inferenceTimeline.avgDurationMs)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Policy deny rate</span>
              <span style={{ color: snapshot.decisionGraph.denyRate > 0.1 ? "#f87171" : "#64748b" }}>
                {(snapshot.decisionGraph.denyRate * 100).toFixed(1)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── Observatory root ──────────────────────────────────────────────────────────

type Tab = "overview" | "models" | "timeline" | "decisions" | "agents";

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "models", label: "Model Health" },
  { id: "timeline", label: "Inference Timeline" },
  { id: "decisions", label: "Decision Graph" },
  { id: "agents", label: "Agent Monitor" },
];

export function Observatory() {
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [timeline, setTimeline] = useState<InferenceTimeline | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [snap, tl] = await Promise.all([fetchObservatorySnapshot(), fetchInferenceTimeline()]);
      setSnapshot(snap);
      setTimeline(tl);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => { void load(); }, 10_000);
    return () => clearInterval(id);
  }, [load]);

  const tabStyle = (active: boolean): React.CSSProperties => ({
    background: active ? "#312e81" : "transparent",
    color: active ? "#c7d2fe" : "#94a3b8",
    border: "none",
    borderRadius: "6px",
    padding: "5px 12px",
    fontSize: "12px",
    cursor: "pointer",
    fontWeight: active ? 600 : 400,
  });

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
        <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 700, color: "#e2e8f0" }}>AI Runtime Observatory</h2>
        <button style={c.btn} onClick={() => void load()} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {err && <div style={c.err}>Error: {err}</div>}

      {/* Tab bar */}
      <div style={{ display: "flex", gap: "4px", marginBottom: "20px", padding: "6px 8px", background: "#1a1d27", borderRadius: "8px", border: "1px solid #2d3148" }}>
        {TABS.map((t) => (
          <button key={t.id} style={tabStyle(tab === t.id)} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {!snapshot ? (
        !loading && <div style={{ color: "#475569", fontSize: "13px" }}>No data yet. Click Refresh.</div>
      ) : (
        <>
          {tab === "overview" && <SystemStateRow snapshot={snapshot} />}
          {tab === "models" && <ModelHealthPanel data={snapshot.modelHealth} />}
          {tab === "timeline" && (
            <InferenceTimelinePanel data={timeline ?? snapshot.inferenceTimeline} />
          )}
          {tab === "decisions" && <DecisionGraphPanel data={snapshot.decisionGraph} />}
          {tab === "agents" && <LiveAgentMonitor data={snapshot.agentMonitor} />}
        </>
      )}

      {snapshot && (
        <div style={{ fontSize: "11px", color: "#334155", marginTop: "16px" }}>
          Snapshot at {new Date(snapshot.snapshotAt).toLocaleTimeString()} · auto-refresh every 10s
        </div>
      )}
    </div>
  );
}
