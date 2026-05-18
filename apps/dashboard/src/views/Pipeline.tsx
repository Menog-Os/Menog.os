import { useState, useEffect, useCallback } from "react";
import type {
  PipelineRunResult,
  PipelineStepRecord,
  PipelineStatusReport,
  PipelineRunInput,
} from "../api.ts";
import {
  runPipeline,
  fetchPipelineRuns,
  fetchPipelineStatus,
} from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const s = {
  h2: { fontSize: 16, fontWeight: 700, color: "#c7d2fe", margin: "0 0 20px" },
  h3: { fontSize: 13, fontWeight: 600, color: "#94a3b8", margin: "0 0 10px" },
  tabs: { display: "flex" as const, gap: 4, marginBottom: 24 },
  tab: (active: boolean): React.CSSProperties => ({
    background: active ? "#312e81" : "#1e2235",
    color: active ? "#c7d2fe" : "#64748b",
    border: "1px solid " + (active ? "#4338ca" : "#2d3148"),
    borderRadius: 6,
    padding: "6px 16px",
    fontSize: 13,
    cursor: "pointer",
    fontWeight: active ? 600 : 400,
  }),
  card: {
    background: "#1e2235",
    border: "1px solid #2d3148",
    borderRadius: 10,
    padding: "18px 20px",
    marginBottom: 16,
  } as React.CSSProperties,
  grid4: { display: "grid" as const, gridTemplateColumns: "repeat(4, 1fr)", gap: 14, marginBottom: 20 },
  grid2: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 20 },
  tile: {
    background: "#1e2235",
    border: "1px solid #2d3148",
    borderRadius: 10,
    padding: "14px 18px",
  } as React.CSSProperties,
  statLabel: { fontSize: 11, color: "#64748b", marginBottom: 4, textTransform: "uppercase" as const, letterSpacing: "0.05em" },
  statValue: { fontSize: 22, fontWeight: 700, color: "#e2e8f0" },
  input: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: 6,
    color: "#e2e8f0",
    padding: "7px 10px",
    fontSize: 13,
    width: "100%",
    boxSizing: "border-box",
  } as React.CSSProperties,
  select: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: 6,
    color: "#e2e8f0",
    padding: "7px 10px",
    fontSize: 13,
  } as React.CSSProperties,
  label: { fontSize: 11, color: "#64748b", marginBottom: 4, display: "block" as const },
  btn: {
    background: "#312e81",
    color: "#c7d2fe",
    border: "1px solid #4338ca",
    borderRadius: 6,
    padding: "7px 20px",
    fontSize: 13,
    cursor: "pointer",
    fontWeight: 600,
  } as React.CSSProperties,
  btnDisabled: {
    background: "#1e2235",
    color: "#64748b",
    border: "1px solid #2d3148",
    borderRadius: 6,
    padding: "7px 20px",
    fontSize: 13,
    cursor: "not-allowed",
    fontWeight: 600,
  } as React.CSSProperties,
  table: { width: "100%", borderCollapse: "collapse" as const, fontSize: 13 },
  th: {
    textAlign: "left" as const, padding: "7px 12px",
    color: "#64748b", fontWeight: 600, borderBottom: "1px solid #2d3148",
    fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.04em",
  },
  td: { padding: "9px 12px", borderBottom: "1px solid #1a1d27", color: "#cbd5e1", verticalAlign: "top" as const },
  mono: { fontFamily: "monospace", fontSize: 11, color: "#94a3b8" } as React.CSSProperties,
  error: { color: "#f87171", fontSize: 12, marginTop: 8 },
};

// ── Step status helpers ───────────────────────────────────────────────────────

const STEP_COLORS: Record<string, string> = {
  completed: "#86efac",
  failed:    "#f87171",
  blocked:   "#f87171",
  skipped:   "#475569",
  running:   "#818cf8",
  pending:   "#334155",
};

const STEP_ICONS: Record<string, string> = {
  completed: "✓",
  failed:    "✗",
  skipped:   "⊘",
  running:   "◌",
  pending:   "○",
};

function StepDot({ status }: { status: string }) {
  return (
    <div style={{
      width: 26, height: 26, borderRadius: "50%",
      background: STEP_COLORS[status] + "22",
      border: `2px solid ${STEP_COLORS[status] ?? "#334155"}`,
      display: "flex", alignItems: "center", justifyContent: "center",
      color: STEP_COLORS[status], fontSize: 13, fontWeight: 700, flexShrink: 0,
    }}>
      {STEP_ICONS[status] ?? "○"}
    </div>
  );
}

function StepWaterfall({ steps }: { steps: PipelineStepRecord[] }) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {steps.map((step, i) => (
        <div key={step.name} style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
          {/* Connector column */}
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 26 }}>
            <StepDot status={step.status} />
            {i < steps.length - 1 && (
              <div style={{ width: 2, flex: 1, minHeight: 18, background: "#2d3148", margin: "2px 0" }} />
            )}
          </div>
          {/* Content */}
          <div style={{ flex: 1, paddingBottom: i < steps.length - 1 ? 6 : 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" as const }}>
              <span style={{ fontWeight: 600, fontSize: 13, color: STEP_COLORS[step.status] ?? "#e2e8f0" }}>
                {step.label}
              </span>
              {step.durationMs !== null && (
                <span style={{ fontSize: 11, color: "#64748b" }}>{step.durationMs}ms</span>
              )}
              {step.status === "skipped" && step.output && (
                <span style={{ fontSize: 11, color: "#475569" }}>
                  ({(step.output as { reason?: string }).reason ?? "skipped"})
                </span>
              )}
            </div>
            {step.error && (
              <div style={{ fontSize: 12, color: "#f87171", marginTop: 2 }}>{step.error}</div>
            )}
            {step.output && step.status === "completed" && (
              <div style={{ fontSize: 11, color: "#64748b", marginTop: 2, lineHeight: 1.6 }}>
                {Object.entries(step.output)
                  .filter(([k]) => k !== "skipped")
                  .slice(0, 4)
                  .map(([k, v]) => {
                    const val = typeof v === "object" ? JSON.stringify(v).slice(0, 60) : String(v).slice(0, 80);
                    return `${k}: ${val}`;
                  })
                  .join(" · ")}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Status banner ─────────────────────────────────────────────────────────────

function StatusBanner({ result }: { result: PipelineRunResult }) {
  const colors: Record<string, [string, string, string]> = {
    completed: ["#052e16", "#86efac", "#14532d"],
    failed:    ["#450a0a", "#f87171", "#7f1d1d"],
    blocked:   ["#3b0764", "#c4b5fd", "#4c1d95"],
  };
  const [bg, fg, border] = colors[result.status] ?? colors["failed"]!;
  return (
    <div style={{ background: bg, border: `1px solid ${border}`, borderRadius: 8, padding: "12px 18px", marginBottom: 20, display: "flex", alignItems: "center", gap: 16 }}>
      <span style={{ fontSize: 15, fontWeight: 700, color: fg }}>
        {result.status === "completed" ? "Pipeline Completed" : result.status === "blocked" ? "Blocked by Compliance" : "Pipeline Failed"}
      </span>
      <span style={{ fontSize: 12, color: fg + "cc" }}>
        {result.totalDurationMs}ms · {result.steps.filter((s) => s.status === "completed").length}/{result.steps.length} steps · model: {result.modelId ?? "none"}
      </span>
      {result.failReason && (
        <span style={{ fontSize: 12, color: fg + "99" }}>— {result.failReason}</span>
      )}
    </div>
  );
}

// ── Run results panels ────────────────────────────────────────────────────────

function InferenceCard({ result }: { result: PipelineRunResult }) {
  if (!result.inference) return null;
  const { inference } = result;
  return (
    <div style={s.card}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <h3 style={{ ...s.h3, margin: 0 }}>Inference Output</h3>
        <span style={s.mono}>{inference.model}</span>
        <span style={{ fontSize: 11, color: "#64748b" }}>via {inference.provider} · {inference.durationMs}ms · ~{inference.tokenEstimate} tokens</span>
      </div>
      <div style={{ background: "#0f1117", borderRadius: 6, padding: "12px 14px", fontSize: 13, color: "#e2e8f0", lineHeight: 1.6, maxHeight: 240, overflow: "auto" }}>
        {inference.content}
      </div>
    </div>
  );
}

function ResultSideCards({ result }: { result: PipelineRunResult }) {
  return (
    <div style={s.grid2}>
      {/* Compliance */}
      <div style={s.tile}>
        <h3 style={s.h3}>Compliance</h3>
        {result.compliance ? (
          <div style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.8 }}>
            <div>Decision: <strong style={{ color: result.compliance.allowed ? "#86efac" : "#f87171" }}>{result.compliance.allowed ? "Allowed" : "Blocked"}</strong></div>
            <div>Risk tier: <strong style={{ color: "#e2e8f0" }}>{result.compliance.tier}</strong></div>
            <div>Score: {result.compliance.score.toFixed(3)}</div>
            <div>Oversight: {result.compliance.oversightType}</div>
            {result.compliance.flags.length > 0 && <div>Flags: {result.compliance.flags.join(", ")}</div>}
          </div>
        ) : <span style={{ fontSize: 12, color: "#475569" }}>Not evaluated</span>}
      </div>

      {/* Memory */}
      <div style={s.tile}>
        <h3 style={s.h3}>Memory</h3>
        {result.memory ? (
          <div style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.8 }}>
            <div>Injected entries: <strong style={{ color: "#e2e8f0" }}>{result.memory.injectedCount}</strong></div>
            <div>Injected tokens: {result.memory.injectedTokens}</div>
            <div>Saved ID: {result.memory.savedId ? <span style={s.mono}>{result.memory.savedId.slice(0, 16)}…</span> : "—"}</div>
          </div>
        ) : <span style={{ fontSize: 12, color: "#475569" }}>Not available</span>}
      </div>

      {/* TTS */}
      <div style={s.tile}>
        <h3 style={s.h3}>TTS Output</h3>
        {result.tts ? (
          <>
            <div style={{ fontSize: 13, color: "#94a3b8", marginBottom: 10, lineHeight: 1.8 }}>
              <div>Voice: <strong style={{ color: "#e2e8f0" }}>{result.tts.voiceId}</strong></div>
              <div>Duration: {result.tts.durationMs}ms · Cache: {result.tts.fromCache ? "hit" : "miss"}</div>
            </div>
            <audio controls style={{ width: "100%", height: 36 }}>
              <source src={`data:audio/wav;base64,${result.tts.audioBase64}`} type="audio/wav" />
            </audio>
          </>
        ) : <span style={{ fontSize: 12, color: "#475569" }}>Not synthesized</span>}
      </div>

      {/* Federation */}
      <div style={s.tile}>
        <h3 style={s.h3}>Federation</h3>
        {result.federation ? (
          <div style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.8 }}>
            <div>Outcome: <strong style={{ color: "#e2e8f0" }}>{result.federation.outcome}</strong></div>
            <div>Peer: {result.federation.peerName ?? "local"}</div>
            <div>Peer ID: {result.federation.peerId ? <span style={s.mono}>{result.federation.peerId.slice(0, 16)}…</span> : "—"}</div>
          </div>
        ) : <span style={{ fontSize: 12, color: "#475569" }}>Not synced</span>}
      </div>
    </div>
  );
}

// ── Run panel ─────────────────────────────────────────────────────────────────

function RunPanel() {
  const [agentId, setAgentId] = useState("pipeline-agent");
  const [message, setMessage] = useState("Hello, what can you help me with today?");
  const [taskType, setTaskType] = useState<PipelineRunInput["taskType"]>("general");
  const [enableTts, setEnableTts] = useState(false);
  const [enableFed, setEnableFed] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PipelineRunResult | null>(null);
  const [err, setErr] = useState("");

  const execute = async () => {
    setRunning(true);
    setErr("");
    setResult(null);
    try {
      const r = await runPipeline({
        agentId,
        messages: [{ role: "user", content: message }],
        taskType,
        enableTts,
        enableFederationSync: enableFed,
      });
      setResult(r);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Pipeline error");
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      <div style={s.card}>
        <h3 style={s.h3}>Configure Run</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
          <div>
            <label style={s.label}>Agent ID</label>
            <input style={s.input} value={agentId} onChange={(e) => setAgentId(e.target.value)} />
          </div>
          <div>
            <label style={s.label}>Task Type</label>
            <select style={{ ...s.select, width: "100%" }} value={taskType} onChange={(e) => setTaskType(e.target.value as typeof taskType)}>
              {["general", "coding", "reasoning", "summarization", "embedding"].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, justifyContent: "flex-end" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#94a3b8", cursor: "pointer" }}>
              <input type="checkbox" checked={enableTts} onChange={(e) => setEnableTts(e.target.checked)} />
              Enable TTS
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#94a3b8", cursor: "pointer" }}>
              <input type="checkbox" checked={enableFed} onChange={(e) => setEnableFed(e.target.checked)} />
              Federation Sync
            </label>
          </div>
        </div>
        <div style={{ marginBottom: 14 }}>
          <label style={s.label}>User Message</label>
          <textarea
            style={{ ...s.input, height: 80, resize: "vertical" }}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
        <button
          style={running ? s.btnDisabled : s.btn}
          onClick={execute}
          disabled={running}
        >
          {running ? "Running pipeline…" : "Run Pipeline"}
        </button>
        {err && <div style={s.error}>{err}</div>}
      </div>

      {running && (
        <div style={{ ...s.card, textAlign: "center", color: "#818cf8" }}>
          <div style={{ fontSize: 13 }}>Executing 10-step pipeline…</div>
          <div style={{ fontSize: 11, color: "#64748b", marginTop: 6 }}>
            runtime check → model resolve → compliance → memory → context → inference → tts → save → federation → emit
          </div>
        </div>
      )}

      {result && (
        <>
          <StatusBanner result={result} />
          <div style={s.grid2}>
            <div>
              <h3 style={s.h3}>Pipeline Steps</h3>
              <div style={{ ...s.card, marginBottom: 0 }}>
                <StepWaterfall steps={result.steps} />
              </div>
            </div>
            <div>
              <InferenceCard result={result} />
              <ResultSideCards result={result} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

// ── History panel ─────────────────────────────────────────────────────────────

function HistoryPanel() {
  const [runs, setRuns] = useState<PipelineRunResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<PipelineRunResult | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetchPipelineRuns();
      setRuns(r.runs);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <div style={{ color: "#64748b" }}>Loading…</div>;

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <h3 style={{ ...s.h3, margin: 0 }}>Recent Runs ({runs.length})</h3>
        <button style={{ ...s.btn, padding: "4px 12px", fontSize: 12 }} onClick={() => void load()}>Refresh</button>
      </div>

      {runs.length === 0 ? (
        <div style={{ color: "#64748b", fontSize: 13 }}>No runs yet. Use the Run tab to start a pipeline.</div>
      ) : (
        <div style={s.card}>
          <table style={s.table}>
            <thead>
              <tr>
                {["Run ID", "Agent", "Task", "Model", "Status", "Duration", "Steps", "Time"].map((h) => (
                  <th key={h} style={s.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr
                  key={r.runId}
                  style={{ cursor: "pointer", background: selected?.runId === r.runId ? "#1a1d2788" : undefined }}
                  onClick={() => setSelected(selected?.runId === r.runId ? null : r)}
                >
                  <td style={s.td}><span style={s.mono}>{r.runId.slice(0, 14)}…</span></td>
                  <td style={s.td}><span style={s.mono}>{r.agentId}</span></td>
                  <td style={s.td}>{r.taskType}</td>
                  <td style={s.td}><span style={s.mono}>{r.modelId ?? "—"}</span></td>
                  <td style={s.td}>
                    <span style={{ color: STEP_COLORS[r.status] ?? "#94a3b8", fontWeight: 600, fontSize: 12 }}>
                      {r.status.toUpperCase()}
                    </span>
                  </td>
                  <td style={s.td}>{r.totalDurationMs}ms</td>
                  <td style={s.td}>
                    {r.steps.filter((s2) => s2.status === "completed").length}/{r.steps.length}
                  </td>
                  <td style={s.td} title={new Date(r.startedAt).toLocaleString()}>
                    {new Date(r.startedAt).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div style={{ marginTop: 20 }}>
          <h3 style={s.h3}>Run Detail — {selected.runId}</h3>
          <StatusBanner result={selected} />
          <div style={s.grid2}>
            <div style={s.card}><StepWaterfall steps={selected.steps} /></div>
            <div>
              <InferenceCard result={selected} />
              <ResultSideCards result={selected} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ── Health panel ──────────────────────────────────────────────────────────────

const SUBSYSTEM_LINKS: Record<string, string> = {
  model_registry:    "models",
  compliance_engine: "compliance",
  context_memory:    "memory",
  inference_bridge:  "sessions",
  tts_runtime:       "voice",
  federated_network: "federation",
};

function HealthPanel({ status }: { status: PipelineStatusReport | null }) {
  if (!status) return <div style={{ color: "#64748b" }}>Loading…</div>;

  const onlineCount = status.subsystems.filter((s) => s.available).length;

  return (
    <>
      <div style={s.grid4}>
        {[
          { label: "Subsystems Online", value: `${onlineCount}/${status.subsystems.length}` },
          { label: "Total Runs", value: status.recentRunCount },
          { label: "Success Rate", value: `${(status.successRate * 100).toFixed(0)}%` },
          { label: "Avg Duration", value: `${status.avgDurationMs}ms` },
        ].map((t) => (
          <div key={t.label} style={s.tile}>
            <div style={s.statLabel}>{t.label}</div>
            <div style={s.statValue}>{t.value}</div>
          </div>
        ))}
      </div>

      <h3 style={s.h3}>Subsystem Connectivity</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {status.subsystems.map((sub) => (
          <div
            key={sub.name}
            style={{
              ...s.tile,
              borderColor: sub.available ? "#14532d" : "#7f1d1d",
              display: "flex", alignItems: "center", gap: 14,
            }}
          >
            <div style={{
              width: 10, height: 10, borderRadius: "50%",
              background: sub.available ? "#86efac" : "#f87171",
              flexShrink: 0,
            }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: "#e2e8f0" }}>{sub.label}</div>
              <div style={{ fontSize: 11, color: "#64748b" }}>{sub.name}</div>
            </div>
            <span style={{
              fontSize: 11, fontWeight: 600,
              color: sub.available ? "#86efac" : "#f87171",
            }}>
              {sub.available ? "ONLINE" : "OFFLINE"}
            </span>
          </div>
        ))}
      </div>

      <div style={{ marginTop: 20 }}>
        <h3 style={s.h3}>Pipeline Sequence</h3>
        <div style={{ ...s.card, padding: "14px 18px" }}>
          {[
            { step: "1. Runtime Check",          desc: "Verify all subsystems are available and ready" },
            { step: "2. Model Resolution",        desc: "Select the best loaded Bonsai model for the task type" },
            { step: "3. Pre-Inference Compliance",desc: "EU AI Act risk classification and policy gate" },
            { step: "4. Memory Retrieval",        desc: "Semantic recall of relevant long-term and skill memories" },
            { step: "5. Context Injection",       desc: "Augment prompt with retrieved memory context" },
            { step: "6. Local Inference",         desc: "Route through Pi-Agent bridge to local Bonsai model" },
            { step: "7. TTS Synthesis",           desc: "Optionally synthesize response as local audio via Supertonic" },
            { step: "8. Memory Persistence",      desc: "Save inference response to long-term memory" },
            { step: "9. Federation Sync",         desc: "Optionally record routing decision in federated network" },
            { step: "10. Event Emission",         desc: "Emit pipeline.run.completed to the runtime event bus" },
          ].map(({ step, desc }, i) => (
            <div key={i} style={{ display: "flex", gap: 14, padding: "6px 0", borderBottom: i < 9 ? "1px solid #1a1d27" : "none" }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "#818cf8", minWidth: 180 }}>{step}</span>
              <span style={{ fontSize: 12, color: "#64748b" }}>{desc}</span>
            </div>
          ))}
        </div>
      </div>

      <div style={{ marginTop: 20 }}>
        <h3 style={s.h3}>Validation Checklist</h3>
        <div style={{ ...s.card, fontSize: 13, color: "#94a3b8", lineHeight: 2 }}>
          {[
            ["Local-only execution", "All inference stays on-device — no external API calls required"],
            ["Runtime observable",   "Every step emits events consumed by the Observatory view"],
            ["Policies enforced",    "Compliance gate blocks non-compliant requests before inference"],
            ["Dashboard updates live","Observable snapshot auto-refreshes every 10 seconds"],
            ["Fallback layers",      "Steps degrade gracefully when optional subsystems are offline"],
            ["No cloud dependency",  "Federation disabled by default; all paths work fully offline"],
          ].map(([name, desc]) => (
            <div key={name} style={{ display: "flex", gap: 10 }}>
              <span style={{ color: "#86efac", fontWeight: 700 }}>✓</span>
              <span><strong style={{ color: "#e2e8f0" }}>{name}</strong> — {desc}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

// ── Root ──────────────────────────────────────────────────────────────────────

type Tab = "run" | "history" | "health";

const TABS: { id: Tab; label: string }[] = [
  { id: "run",     label: "Run Pipeline" },
  { id: "history", label: "Run History" },
  { id: "health",  label: "System Health" },
];

export function Pipeline() {
  const [tab, setTab] = useState<Tab>("run");
  const [status, setStatus] = useState<PipelineStatusReport | null>(null);

  useEffect(() => {
    const load = () => {
      fetchPipelineStatus().then(setStatus).catch(() => null);
    };
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, []);

  const onlineCount = status ? status.subsystems.filter((s) => s.available).length : null;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, marginBottom: 20 }}>
        <h2 style={{ ...s.h2, margin: 0 }}>Agent Pipeline</h2>
        <span style={{ fontSize: 12, color: "#64748b" }}>Phase 1.2 — End-to-end sovereign AI runtime integration</span>
        {onlineCount !== null && (
          <span style={{ fontSize: 12, color: onlineCount >= 4 ? "#86efac" : "#fbbf24" }}>
            {onlineCount}/{status!.subsystems.length} subsystems online
          </span>
        )}
      </div>

      <div style={s.tabs}>
        {TABS.map((t) => (
          <button key={t.id} style={s.tab(tab === t.id)} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "run"     && <RunPanel />}
      {tab === "history" && <HistoryPanel />}
      {tab === "health"  && <HealthPanel status={status} />}
    </div>
  );
}
