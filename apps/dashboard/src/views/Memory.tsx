import { useState, useEffect } from "react";
import {
  fetchMemoryStatus,
  rememberMemory,
  recallMemory,
  listAgentMemories,
  forgetMemory,
} from "../api.ts";
import type {
  ContextMemoryDiagnostics,
  MemoryType,
  MemoryEntryRecord,
  SearchResultRecord,
  RecallResult,
} from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const css = {
  root: { display: "flex" as const, flexDirection: "column" as const, gap: "20px" },
  heading: { fontSize: "18px", fontWeight: 700, color: "#e2e8f0", margin: 0 },
  subheading: { fontSize: "14px", fontWeight: 600, color: "#94a3b8", margin: 0 },
  card: {
    background: "#1a1d27",
    border: "1px solid #2d3148",
    borderRadius: "10px",
    padding: "16px",
  },
  grid2: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "16px" },
  statGrid: { display: "grid" as const, gridTemplateColumns: "repeat(4, 1fr)", gap: "12px" },
  statCard: {
    background: "#1a1d27",
    border: "1px solid #2d3148",
    borderRadius: "8px",
    padding: "12px 16px",
    textAlign: "center" as const,
  },
  statValue: { fontSize: "22px", fontWeight: 700, color: "#818cf8" },
  statLabel: { fontSize: "11px", color: "#64748b", marginTop: "2px" },
  badge: (color: string) => ({
    display: "inline-block",
    padding: "2px 8px",
    borderRadius: "999px",
    fontSize: "11px",
    fontWeight: 600,
    background: color + "22",
    color,
    border: `1px solid ${color}44`,
  }),
  typeTab: (active: boolean) => ({
    padding: "4px 12px",
    borderRadius: "999px",
    fontSize: "12px",
    cursor: "pointer" as const,
    border: "none",
    background: active ? "#312e81" : "#1e2235",
    color: active ? "#c7d2fe" : "#64748b",
    fontWeight: active ? 600 : 400,
  }),
  row: { display: "flex" as const, gap: "8px", alignItems: "center" as const, flexWrap: "wrap" as const },
  input: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "13px",
    padding: "7px 10px",
    flex: 1,
    minWidth: "140px",
  },
  textarea: {
    width: "100%",
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "13px",
    padding: "10px",
    resize: "vertical" as const,
    fontFamily: "inherit",
    boxSizing: "border-box" as const,
    minHeight: "72px",
  },
  select: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "13px",
    padding: "7px 10px",
  },
  btn: (v: "primary" | "danger" | "ghost") => ({
    padding: "7px 14px",
    borderRadius: "6px",
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer" as const,
    border: "none",
    background: v === "primary" ? "#4f46e5" : v === "danger" ? "#7f1d1d" : "#1e2235",
    color: v === "danger" ? "#fca5a5" : "#e2e8f0",
  }),
  entryRow: {
    padding: "10px 0",
    borderBottom: "1px solid #1e2235",
    display: "flex" as const,
    gap: "10px",
    alignItems: "flex-start" as const,
  },
  entryMeta: { fontSize: "11px", color: "#64748b" },
  error: { color: "#f87171", fontSize: "12px" },
  hint: { color: "#64748b", fontSize: "11px" },
  scoreBar: (score: number) => ({
    height: "4px",
    borderRadius: "2px",
    background: `linear-gradient(90deg, #818cf8 ${Math.round(score * 100)}%, #1e2235 ${Math.round(score * 100)}%)`,
    marginTop: "4px",
    width: "80px",
  }),
};

const TYPE_COLORS: Record<MemoryType, string> = {
  agent: "#818cf8",
  short_term: "#34d399",
  long_term: "#fbbf24",
  skill: "#f472b6",
};

const TYPE_LABELS: Record<MemoryType, string> = {
  agent: "Agent",
  short_term: "Short-term",
  long_term: "Long-term",
  skill: "Skill",
};

// ── Stats cards ───────────────────────────────────────────────────────────────

function StatsSection({ diag }: { diag: ContextMemoryDiagnostics }) {
  const stats = [
    { label: "Total entries", value: diag.stats.totalEntries },
    { label: "Total tokens", value: diag.stats.totalTokens.toLocaleString() },
    { label: "Agents", value: diag.stats.agentCount },
    { label: "Avg retrieval", value: diag.avgRetrievalMs > 0 ? `${diag.avgRetrievalMs}ms` : "—" },
  ];
  return (
    <div style={css.statGrid}>
      {stats.map((s) => (
        <div key={s.label} style={css.statCard}>
          <div style={css.statValue}>{s.value}</div>
          <div style={css.statLabel}>{s.label}</div>
        </div>
      ))}
    </div>
  );
}

// ── Runtime diagnostics card ──────────────────────────────────────────────────

function DiagCard({ diag }: { diag: ContextMemoryDiagnostics }) {
  return (
    <div style={css.card}>
      <p style={{ ...css.subheading, marginBottom: "12px" }}>Runtime</p>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "12px" }}>
        <div style={{ color: "#64748b" }}>Vector dim</div>
        <div style={{ color: "#94a3b8" }}>{diag.vectorDim}</div>
        <div style={{ color: "#64748b" }}>Token budget</div>
        <div style={{ color: "#94a3b8" }}>{diag.maxTokensPerContext.toLocaleString()}</div>
        <div style={{ color: "#64748b" }}>Writes</div>
        <div style={{ color: "#94a3b8" }}>{diag.writeCount}</div>
        <div style={{ color: "#64748b" }}>Retrievals</div>
        <div style={{ color: "#94a3b8" }}>{diag.retrievalCount}</div>
        <div style={{ color: "#64748b" }}>Context hit rate</div>
        <div style={{ color: diag.cacheHitRate > 50 ? "#34d399" : "#94a3b8" }}>{diag.cacheHitRate}%</div>
      </div>
    </div>
  );
}

// ── Memory type breakdown card ────────────────────────────────────────────────

function TypeBreakdownCard({ diag }: { diag: ContextMemoryDiagnostics }) {
  const types: MemoryType[] = ["agent", "short_term", "long_term", "skill"];
  return (
    <div style={css.card}>
      <p style={{ ...css.subheading, marginBottom: "12px" }}>By type</p>
      <div style={{ display: "flex", flexDirection: "column" as const, gap: "8px" }}>
        {types.map((t) => {
          const count = diag.stats.byType[t] ?? 0;
          const pct = diag.stats.totalEntries > 0
            ? Math.round((count / diag.stats.totalEntries) * 100)
            : 0;
          return (
            <div key={t} style={css.row}>
              <span style={css.badge(TYPE_COLORS[t])}>{TYPE_LABELS[t]}</span>
              <div style={{ flex: 1, height: "6px", borderRadius: "3px", background: "#0f1117", overflow: "hidden" as const }}>
                <div style={{ width: `${pct}%`, height: "100%", background: TYPE_COLORS[t], borderRadius: "3px" }} />
              </div>
              <span style={{ fontSize: "12px", color: "#94a3b8", minWidth: "28px", textAlign: "right" as const }}>{count}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Remember panel ────────────────────────────────────────────────────────────

function RememberPanel({ onSuccess }: { onSuccess: () => void }) {
  const [agentId, setAgentId] = useState("agent-001");
  const [memType, setMemType] = useState<MemoryType>("short_term");
  const [content, setContent] = useState("");
  const [tags, setTags] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    if (!content.trim()) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await rememberMemory({
        agentId,
        memoryType: memType,
        content: content.trim(),
        tags: tags ? tags.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
      });
      setResult(res.id);
      setContent("");
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={css.card}>
      <p style={{ ...css.subheading, marginBottom: "14px" }}>Remember</p>
      <div style={{ display: "flex", flexDirection: "column" as const, gap: "10px" }}>
        <div style={css.row}>
          <input style={css.input} placeholder="Agent ID" value={agentId} onChange={(e) => setAgentId(e.target.value)} />
          <select style={css.select} value={memType} onChange={(e) => setMemType(e.target.value as MemoryType)}>
            {(["agent", "short_term", "long_term", "skill"] as MemoryType[]).map((t) => (
              <option key={t} value={t}>{TYPE_LABELS[t]}</option>
            ))}
          </select>
        </div>
        <textarea
          style={css.textarea}
          placeholder="Memory content…"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={3}
        />
        <div style={css.row}>
          <input style={{ ...css.input, fontSize: "12px" }} placeholder="Tags (comma-separated)" value={tags} onChange={(e) => setTags(e.target.value)} />
          <button style={css.btn("primary")} onClick={handleSubmit} disabled={loading || !content.trim()}>
            {loading ? "Storing…" : "Remember"}
          </button>
        </div>
        {error && <p style={css.error}>{error}</p>}
        {result && <p style={{ fontSize: "12px", color: "#34d399" }}>Stored — id: {result}</p>}
      </div>
    </div>
  );
}

// ── Recall panel ──────────────────────────────────────────────────────────────

function RecallPanel() {
  const [agentId, setAgentId] = useState("agent-001");
  const [queryText, setQueryText] = useState("");
  const [topK, setTopK] = useState("10");
  const [minScore, setMinScore] = useState("0");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<RecallResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleRecall() {
    if (!queryText.trim()) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await recallMemory({
        agentId,
        queryText: queryText.trim(),
        topK: parseInt(topK),
        minScore: parseFloat(minScore),
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={css.card}>
      <p style={{ ...css.subheading, marginBottom: "14px" }}>Semantic Recall</p>
      <div style={{ display: "flex", flexDirection: "column" as const, gap: "10px" }}>
        <div style={css.row}>
          <input style={css.input} placeholder="Agent ID" value={agentId} onChange={(e) => setAgentId(e.target.value)} />
          <label style={{ fontSize: "12px", color: "#64748b" }}>
            Top-K
            <input type="number" min={1} max={100} value={topK} onChange={(e) => setTopK(e.target.value)}
              style={{ ...css.select, width: "60px", marginLeft: "6px" }} />
          </label>
          <label style={{ fontSize: "12px", color: "#64748b" }}>
            Min score
            <input type="number" min={0} max={1} step={0.05} value={minScore} onChange={(e) => setMinScore(e.target.value)}
              style={{ ...css.select, width: "64px", marginLeft: "6px" }} />
          </label>
        </div>
        <div style={css.row}>
          <input style={css.input} placeholder="Query text…" value={queryText} onChange={(e) => setQueryText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void handleRecall()} />
          <button style={css.btn("primary")} onClick={handleRecall} disabled={loading || !queryText.trim()}>
            {loading ? "Searching…" : "Recall"}
          </button>
        </div>

        {error && <p style={css.error}>{error}</p>}

        {result && (
          <div>
            <div style={{ ...css.row, marginBottom: "10px", fontSize: "12px", color: "#64748b" }}>
              <span>{result.totalCandidates} candidates</span>
              <span>{result.durationMs}ms</span>
              <span>query hash: {result.queryTextHash}</span>
              {result.contextWindow.compressionApplied && (
                <span style={css.badge("#fbbf24")}>compressed ({result.contextWindow.droppedCount} dropped)</span>
              )}
            </div>

            {result.searchResults.length === 0 ? (
              <p style={css.hint}>No results found.</p>
            ) : (
              result.searchResults.map((r) => (
                <div key={r.id} style={css.entryRow}>
                  <div style={{ flex: 1 }}>
                    <div style={css.row}>
                      <span style={css.badge(TYPE_COLORS[r.memoryType])}>{TYPE_LABELS[r.memoryType]}</span>
                      <span style={{ fontSize: "12px", color: "#e2e8f0", fontWeight: 600 }}>#{r.rank}</span>
                      {r.tags.map((tag) => (
                        <span key={tag} style={{ fontSize: "11px", color: "#64748b" }}>#{tag}</span>
                      ))}
                    </div>
                    <div style={{ fontSize: "11px", color: "#64748b", marginTop: "4px" }}>
                      hash: {r.textHash} · {r.tokenCount} tokens · accessed {r.accessCount}×
                    </div>
                    <div style={css.scoreBar(r.score)} />
                    <div style={{ fontSize: "11px", color: "#818cf8", marginTop: "2px" }}>
                      similarity: {(r.score * 100).toFixed(1)}%
                    </div>
                  </div>
                </div>
              ))
            )}

            <div style={{ marginTop: "12px", padding: "10px", background: "#0f1117", borderRadius: "6px", fontSize: "12px" }}>
              <div style={{ color: "#64748b", marginBottom: "6px" }}>
                Context window: {result.contextWindow.totalTokens} / {result.contextWindow.maxTokens} tokens
                · {result.contextWindow.entries.length} entries
              </div>
              {result.contextWindow.entries.map((e) => (
                <div key={e.id} style={{ padding: "6px 0", borderBottom: "1px solid #1e2235", color: "#94a3b8", fontSize: "12px" }}>
                  <span style={css.badge(TYPE_COLORS[e.memoryType])}>{TYPE_LABELS[e.memoryType]}</span>{" "}
                  <span style={{ marginLeft: "6px" }}>{e.text}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Agent memory browser ──────────────────────────────────────────────────────

function MemoryBrowser() {
  const [agentId, setAgentId] = useState("agent-001");
  const [activeType, setActiveType] = useState<MemoryType | undefined>(undefined);
  const [entries, setEntries] = useState<MemoryEntryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (!agentId.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listAgentMemories(agentId, activeType);
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [agentId, activeType]);

  async function handleForget(id: string) {
    try {
      await forgetMemory(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch { /* non-fatal */ }
  }

  const types: Array<MemoryType | undefined> = [undefined, "agent", "short_term", "long_term", "skill"];

  return (
    <div style={css.card}>
      <div style={{ ...css.row, marginBottom: "14px" }}>
        <p style={css.subheading}>Agent Memory Browser</p>
        <input style={{ ...css.input, maxWidth: "160px" }} placeholder="Agent ID" value={agentId}
          onChange={(e) => setAgentId(e.target.value)} />
        <button style={css.btn("ghost")} onClick={() => void load()}>Load</button>
      </div>

      <div style={{ ...css.row, marginBottom: "12px" }}>
        {types.map((t) => (
          <button key={t ?? "all"} style={css.typeTab(activeType === t)} onClick={() => setActiveType(t)}>
            {t ? TYPE_LABELS[t] : "All"}
          </button>
        ))}
      </div>

      {error && <p style={css.error}>{error}</p>}
      {loading && <p style={css.hint}>Loading…</p>}
      {!loading && entries.length === 0 && <p style={css.hint}>No memories found for this agent.</p>}

      {entries.map((e) => (
        <div key={e.id} style={css.entryRow}>
          <div style={{ flex: 1 }}>
            <div style={css.row}>
              <span style={css.badge(TYPE_COLORS[e.memoryType])}>{TYPE_LABELS[e.memoryType]}</span>
              <span style={{ fontSize: "11px", color: "#94a3b8" }}>{e.tokenCount} tokens</span>
              {e.tags.map((tag) => <span key={tag} style={{ fontSize: "11px", color: "#64748b" }}>#{tag}</span>)}
            </div>
            <div style={css.entryMeta}>
              hash: {e.textHash} · accessed {e.accessCount}× ·{" "}
              {new Date(e.createdAt).toLocaleString()}
            </div>
          </div>
          <button style={{ ...css.btn("danger"), padding: "3px 8px", fontSize: "11px" }}
            onClick={() => void handleForget(e.id)}>
            Forget
          </button>
        </div>
      ))}
    </div>
  );
}

// ── Main view ─────────────────────────────────────────────────────────────────

export function Memory() {
  const [diag, setDiag] = useState<ContextMemoryDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setDiag(await fetchMemoryStatus());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 8000);
    return () => clearInterval(id);
  }, []);

  if (error) {
    return (
      <div style={css.root}>
        <p style={css.heading}>Memory</p>
        <p style={{ color: "#f87171", fontSize: "13px" }}>{error}</p>
      </div>
    );
  }

  if (!diag) {
    return (
      <div style={css.root}>
        <p style={css.heading}>Memory</p>
        <p style={{ color: "#64748b", fontSize: "13px" }}>Loading context memory…</p>
      </div>
    );
  }

  return (
    <div style={css.root}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <p style={css.heading}>Memory</p>
        <button style={css.btn("ghost")} onClick={() => void load()}>Refresh</button>
      </div>

      <StatsSection diag={diag} />

      <div style={css.grid2}>
        <DiagCard diag={diag} />
        <TypeBreakdownCard diag={diag} />
      </div>

      <div style={css.grid2}>
        <RememberPanel onSuccess={() => void load()} />
        <RecallPanel />
      </div>

      <MemoryBrowser />
    </div>
  );
}
