import { useEffect, useState, useCallback, useRef } from "react";
import {
  fetchSessions,
  fetchAgents,
  createSession,
  destroySession,
  sendPrompt,
} from "../api.ts";
import type {
  AgentBridgeSession,
  SessionStats,
  AgentRecord,
  PromptResultResponse,
} from "../api.ts";

// ── Status colours ────────────────────────────────────────────────────────────

const STATUS_COLOR: Record<string, string> = {
  active:    "#4ade80",
  idle:      "#60a5fa",
  completed: "#64748b",
  failed:    "#f87171",
};

// ── Styles ────────────────────────────────────────────────────────────────────

const css = {
  root: { display: "flex" as const, gap: "20px", height: "calc(100vh - 120px)", minHeight: "500px" },
  sidebar: { width: "300px", flexShrink: 0, display: "flex" as const, flexDirection: "column" as const, gap: "12px" },
  statsRow: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "8px" },
  stat: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "8px", padding: "12px 14px" },
  statLabel: { fontSize: "10px", fontWeight: 600, color: "#64748b", textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: "4px" },
  statValue: { fontSize: "20px", fontWeight: 700, color: "#e2e8f0" },
  newSessionBox: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "10px", padding: "14px" },
  label: { fontSize: "11px", fontWeight: 600, color: "#64748b", marginBottom: "6px" },
  select: { width: "100%", background: "#0f1117", border: "1px solid #2d3148", borderRadius: "6px", padding: "7px 10px", color: "#e2e8f0", fontSize: "13px", marginBottom: "8px" },
  btnPrimary: { width: "100%", padding: "8px", borderRadius: "6px", border: "none", background: "#312e81", color: "#c7d2fe", fontSize: "12px", fontWeight: 600, cursor: "pointer" as const },
  sessionList: { flex: 1, overflowY: "auto" as const, display: "flex" as const, flexDirection: "column" as const, gap: "6px" },
  sessionCard: (active: boolean, selected: boolean) => ({
    background: selected ? "#1e2a4a" : "#1a1d27",
    border: `1px solid ${selected ? "#4361ee" : active ? "#4ade8033" : "#2d3148"}`,
    borderRadius: "8px",
    padding: "10px 12px",
    cursor: "pointer" as const,
  }),
  sessionAgent: { fontSize: "12px", fontWeight: 600, color: "#e2e8f0" },
  sessionMeta: { fontSize: "11px", color: "#64748b", marginTop: "3px" },
  statusDot: (s: string) => ({
    display: "inline-block",
    width: "7px",
    height: "7px",
    borderRadius: "50%",
    background: STATUS_COLOR[s] ?? "#64748b",
    marginRight: "5px",
  }),
  chatPane: { flex: 1, display: "flex" as const, flexDirection: "column" as const, background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "10px", overflow: "hidden" },
  chatHeader: { padding: "14px 18px", borderBottom: "1px solid #2d3148", display: "flex" as const, justifyContent: "space-between", alignItems: "center" },
  chatHeaderTitle: { fontSize: "13px", fontWeight: 600, color: "#e2e8f0" },
  chatHeaderMeta: { fontSize: "11px", color: "#64748b" },
  chatMessages: { flex: 1, overflowY: "auto" as const, padding: "16px", display: "flex" as const, flexDirection: "column" as const, gap: "12px" },
  msgBubble: (role: string) => ({
    maxWidth: "85%",
    alignSelf: role === "user" ? "flex-end" as const : "flex-start" as const,
    background: role === "user" ? "#312e81" : role === "assistant" ? "#1e2235" : "#0f1117",
    border: `1px solid ${role === "user" ? "#4338ca" : "#2d3148"}`,
    borderRadius: "10px",
    padding: "10px 14px",
    fontSize: "13px",
    color: role === "system" ? "#64748b" : "#e2e8f0",
    whiteSpace: "pre-wrap" as const,
    wordBreak: "break-word" as const,
  }),
  msgRole: { fontSize: "10px", fontWeight: 600, color: "#64748b", marginBottom: "5px", textTransform: "uppercase" as const, letterSpacing: "0.06em" },
  msgMeta: { fontSize: "10px", color: "#475569", marginTop: "6px" },
  chatInput: { borderTop: "1px solid #2d3148", padding: "12px 16px", display: "flex" as const, gap: "10px", alignItems: "flex-end" },
  textarea: { flex: 1, background: "#0f1117", border: "1px solid #2d3148", borderRadius: "8px", padding: "9px 12px", color: "#e2e8f0", fontSize: "13px", resize: "none" as const, fontFamily: "inherit", minHeight: "40px", maxHeight: "120px" },
  sendBtn: (busy: boolean) => ({ padding: "9px 18px", borderRadius: "6px", border: "none", background: busy ? "#1e2235" : "#312e81", color: busy ? "#475569" : "#c7d2fe", fontSize: "12px", fontWeight: 600, cursor: busy ? "not-allowed" as const : "pointer" as const }),
  emptyState: { flex: 1, display: "flex" as const, alignItems: "center", justifyContent: "center", color: "#475569", fontSize: "13px", flexDirection: "column" as const, gap: "10px" },
  errorMsg: { color: "#f87171", fontSize: "12px", padding: "8px 12px", background: "#2a1a1a", borderRadius: "6px" },
  destroyBtn: { background: "transparent", border: "none", color: "#64748b", cursor: "pointer" as const, fontSize: "11px", padding: "2px 6px" },
  taskSelect: { background: "#0f1117", border: "1px solid #2d3148", borderRadius: "6px", padding: "7px 10px", color: "#e2e8f0", fontSize: "12px" },
};

// ── Chat message types ────────────────────────────────────────────────────────

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  durationMs?: number;
  provider?: string;
  tokens?: number;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function Sessions() {
  const [sessions, setSessions] = useState<AgentBridgeSession[]>([]);
  const [stats, setStats] = useState<SessionStats>({ total: 0, active: 0, completed: 0, failed: 0 });
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [chatHistories, setChatHistories] = useState<Record<string, ChatMessage[]>>({});
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [inputText, setInputText] = useState("");
  const [taskType, setTaskType] = useState<string>("general");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(() => {
    fetchSessions()
      .then(({ sessions: s, stats: st }) => { setSessions(s); setStats(st); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    fetchAgents()
      .then(({ agents: a }) => {
        setAgents(a);
        if (a.length > 0 && !selectedAgentId) setSelectedAgentId(a[0]!.id);
      })
      .catch(() => {});
  }, [refresh, selectedAgentId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatHistories, selectedSessionId]);

  const selectedSession = sessions.find((s) => s.id === selectedSessionId) ?? null;
  const history = selectedSessionId ? (chatHistories[selectedSessionId] ?? []) : [];

  async function handleCreateSession() {
    if (!selectedAgentId) return;
    setCreating(true);
    setError(null);
    try {
      const session = await createSession(selectedAgentId);
      refresh();
      setSelectedSessionId(session.id);
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setCreating(false);
    }
  }

  async function handleDestroySession(sessionId: string, e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await destroySession(sessionId);
      if (selectedSessionId === sessionId) setSelectedSessionId(null);
      refresh();
    } catch {}
  }

  async function handleSend() {
    if (!selectedSessionId || !inputText.trim() || busy) return;
    const text = inputText.trim();
    setInputText("");
    setBusy(true);
    setError(null);

    const userMsg: ChatMessage = { role: "user", content: text };
    setChatHistories((prev) => ({
      ...prev,
      [selectedSessionId]: [...(prev[selectedSessionId] ?? []), userMsg],
    }));

    try {
      const result: PromptResultResponse = await sendPrompt(selectedSessionId, {
        messages: [
          ...(chatHistories[selectedSessionId] ?? []).filter((m) => m.role !== "system"),
          { role: "user", content: text },
        ],
        taskType: taskType as PromptInput["taskType"],
      });

      const assistantMsg: ChatMessage = {
        role: "assistant",
        content: result.response.content,
        durationMs: result.durationMs,
        provider: result.response.provider,
        tokens: result.response.usage.totalTokens,
      };

      setChatHistories((prev) => ({
        ...prev,
        [selectedSessionId]: [...(prev[selectedSessionId] ?? []), assistantMsg],
      }));

      refresh();
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  return (
    <div style={css.root}>
      {/* ── Sidebar ── */}
      <div style={css.sidebar}>
        <div style={css.statsRow}>
          {(["total", "active", "completed", "failed"] as const).map((k) => (
            <div key={k} style={css.stat}>
              <div style={css.statLabel}>{k}</div>
              <div style={css.statValue}>{stats[k]}</div>
            </div>
          ))}
        </div>

        <div style={css.newSessionBox}>
          <div style={css.label}>New Session</div>
          <select
            style={css.select}
            value={selectedAgentId}
            onChange={(e) => setSelectedAgentId(e.target.value)}
          >
            {agents.length === 0
              ? <option value="">No agents registered</option>
              : agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.type})</option>)
            }
          </select>
          <button
            style={css.btnPrimary}
            disabled={!selectedAgentId || creating}
            onClick={handleCreateSession}
          >
            {creating ? "Creating…" : "+ Create Session"}
          </button>
          {error && <div style={{ ...css.errorMsg, marginTop: "8px" }}>{error}</div>}
        </div>

        <div style={css.sessionList}>
          {sessions.length === 0
            ? <div style={{ color: "#475569", fontSize: "12px", textAlign: "center" as const, padding: "16px" }}>No sessions yet</div>
            : sessions.map((s) => (
              <div
                key={s.id}
                style={css.sessionCard(
                  s.status === "active" || s.status === "idle",
                  s.id === selectedSessionId,
                )}
                onClick={() => setSelectedSessionId(s.id)}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div style={css.sessionAgent}>{s.agentId}</div>
                  <button
                    style={css.destroyBtn}
                    onClick={(e) => handleDestroySession(s.id, e)}
                    title="Destroy session"
                  >
                    ✕
                  </button>
                </div>
                <div style={css.sessionMeta}>
                  <span style={css.statusDot(s.status)} />
                  {s.status}
                  {" · "}{s.promptCount} prompts
                  {" · "}{s.skillCount} skills
                </div>
              </div>
            ))
          }
        </div>
      </div>

      {/* ── Chat pane ── */}
      <div style={css.chatPane}>
        {!selectedSession ? (
          <div style={css.emptyState}>
            <div style={{ fontSize: "24px" }}>⬡</div>
            <div>Select or create a session to start prompting</div>
          </div>
        ) : (
          <>
            <div style={css.chatHeader}>
              <div>
                <div style={css.chatHeaderTitle}>Session — {selectedSession.id}</div>
                <div style={css.chatHeaderMeta}>
                  Agent: {selectedSession.agentId}
                  {selectedSession.preferredProvider && ` · Provider: ${selectedSession.preferredProvider}`}
                  {" · "}{selectedSession.promptCount} prompts
                </div>
              </div>
              <select
                style={css.taskSelect}
                value={taskType}
                onChange={(e) => setTaskType(e.target.value)}
              >
                {["general", "coding", "reasoning", "summarization"].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>

            <div style={css.chatMessages}>
              {history.length === 0 && (
                <div style={{ color: "#475569", fontSize: "13px", textAlign: "center" as const }}>
                  No messages yet — type below to start
                </div>
              )}
              {history.map((msg, i) => (
                <div key={i} style={css.msgBubble(msg.role)}>
                  <div style={css.msgRole}>{msg.role}</div>
                  {msg.content}
                  {(msg.durationMs != null || msg.provider) && (
                    <div style={css.msgMeta}>
                      {msg.provider && `${msg.provider}`}
                      {msg.durationMs != null && ` · ${msg.durationMs}ms`}
                      {msg.tokens != null && ` · ${msg.tokens} tokens`}
                    </div>
                  )}
                </div>
              ))}
              {busy && (
                <div style={css.msgBubble("assistant")}>
                  <div style={css.msgRole}>assistant</div>
                  <span style={{ color: "#475569" }}>Generating…</span>
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            {error && <div style={{ padding: "0 16px 8px" }}><div style={css.errorMsg}>{error}</div></div>}

            <div style={css.chatInput}>
              <textarea
                style={css.textarea}
                value={inputText}
                placeholder="Type a message… (Enter to send, Shift+Enter for newline)"
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                disabled={busy || selectedSession.status === "completed" || selectedSession.status === "failed"}
              />
              <button
                style={css.sendBtn(busy)}
                onClick={handleSend}
                disabled={busy || !inputText.trim()}
              >
                {busy ? "…" : "Send"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Alias for PromptInput used inside component
interface PromptInput {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  taskType?: "general" | "coding" | "reasoning" | "summarization" | "embedding" | "tts";
}
