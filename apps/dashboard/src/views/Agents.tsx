import { useEffect, useRef, useState } from "react";
import { fetchAgents, registerAgent, setAgentState } from "../api.ts";
import type { AgentRecord, RegisterAgentInput } from "../api.ts";

const STATE_COLOR: Record<string, string> = {
  REGISTERED: "#818cf8",
  ACTIVE:     "#4ade80",
  PAUSED:     "#facc15",
  STOPPED:    "#64748b",
  ERROR:      "#f87171",
};

const VALID_TRANSITIONS: Record<string, string[]> = {
  REGISTERED: ["ACTIVE", "STOPPED", "ERROR"],
  ACTIVE:     ["PAUSED", "STOPPED", "ERROR"],
  PAUSED:     ["ACTIVE", "STOPPED", "ERROR"],
  STOPPED:    [],
  ERROR:      [],
};

const AGENT_TYPES = ["WORKER", "ORCHESTRATOR", "OBSERVER", "GATEWAY"] as const;

const css = {
  table: { width: "100%", borderCollapse: "collapse" as const },
  th: { textAlign: "left" as const, fontSize: "11px", color: "#64748b", fontWeight: 600, padding: "8px 12px", borderBottom: "1px solid #2d3148" },
  td: { padding: "10px 12px", fontSize: "13px", borderBottom: "1px solid #1e2235", verticalAlign: "top" as const },
  badge: (state: string) => ({
    display: "inline-block",
    background: `${STATE_COLOR[state] ?? "#64748b"}22`,
    color: STATE_COLOR[state] ?? "#64748b",
    borderRadius: "4px",
    padding: "2px 8px",
    fontSize: "11px",
    fontWeight: 600,
    border: `1px solid ${STATE_COLOR[state] ?? "#64748b"}44`,
  }),
  pill: { display: "inline-block", background: "#1e2235", borderRadius: "4px", padding: "2px 7px", fontSize: "11px", color: "#94a3b8", marginRight: "4px" },
  stateBtn: { background: "#1e2235", border: "1px solid #2d3148", borderRadius: "4px", color: "#94a3b8", padding: "3px 8px", fontSize: "11px", cursor: "pointer" as const, marginRight: "4px" },
  section: { marginTop: "32px" },
  title: { fontSize: "15px", fontWeight: 600, color: "#e2e8f0", marginBottom: "16px" },
  form: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "10px", padding: "20px", display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "12px" },
  label: { fontSize: "12px", color: "#94a3b8", display: "block" as const, marginBottom: "4px" },
  input: { width: "100%", background: "#0f1117", border: "1px solid #2d3148", borderRadius: "6px", color: "#e2e8f0", padding: "8px 10px", fontSize: "13px", boxSizing: "border-box" as const },
  select: { width: "100%", background: "#0f1117", border: "1px solid #2d3148", borderRadius: "6px", color: "#e2e8f0", padding: "8px 10px", fontSize: "13px", boxSizing: "border-box" as const },
  submitRow: { gridColumn: "1 / -1" as const, display: "flex" as const, gap: "12px", alignItems: "center" as const },
  submit: { background: "#4f46e5", color: "#fff", border: "none", borderRadius: "6px", padding: "8px 18px", fontSize: "13px", fontWeight: 600, cursor: "pointer" as const },
  feedback: (ok: boolean) => ({ fontSize: "13px", color: ok ? "#4ade80" : "#f87171" }),
  empty: { color: "#64748b", fontSize: "14px", padding: "32px 0", textAlign: "center" as const },
  loading: { color: "#64748b", fontSize: "14px" },
  error: { color: "#f87171", fontSize: "14px", padding: "16px", background: "#2a1a1a", borderRadius: "8px" },
};

const BLANK: RegisterAgentInput = { id: "", name: "", type: "WORKER", capabilities: [], version: "1.0.0", entrypoint: "agent.ts" };

export function Agents() {
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RegisterAgentInput>(BLANK);
  const [capStr, setCapStr] = useState("");
  const [submitMsg, setSubmitMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submitRef = useRef(false);

  function reload() {
    setLoading(true);
    fetchAgents()
      .then((r) => setAgents(r.agents))
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }

  useEffect(reload, []);

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (submitRef.current) return;
    submitRef.current = true;
    setSubmitMsg(null);
    try {
      const caps = capStr.split(",").map((s) => s.trim()).filter(Boolean);
      await registerAgent({ ...form, capabilities: caps });
      setSubmitMsg({ ok: true, text: `Agent "${form.id}" registered.` });
      setForm(BLANK);
      setCapStr("");
      reload();
    } catch (err) {
      setSubmitMsg({ ok: false, text: String(err) });
    } finally {
      submitRef.current = false;
    }
  }

  async function handleStateChange(id: string, state: string) {
    try {
      await setAgentState(id, state);
      reload();
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div>
      <div style={css.title}>Agents</div>

      {loading && <p style={css.loading}>Loading agents…</p>}
      {error && <p style={css.error}>Error: {error}</p>}

      {!loading && agents.length === 0 && (
        <p style={css.empty}>No agents registered yet.</p>
      )}

      {agents.length > 0 && (
        <table style={css.table}>
          <thead>
            <tr>
              <th style={css.th}>ID</th>
              <th style={css.th}>Name</th>
              <th style={css.th}>Type</th>
              <th style={css.th}>State</th>
              <th style={css.th}>Capabilities</th>
              <th style={css.th}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => (
              <tr key={a.id}>
                <td style={{ ...css.td, fontFamily: "monospace", fontSize: "12px" }}>{a.id}</td>
                <td style={css.td}>{a.name}</td>
                <td style={{ ...css.td, color: "#94a3b8" }}>{a.type}</td>
                <td style={css.td}><span style={css.badge(a.state)}>{a.state}</span></td>
                <td style={css.td}>
                  {a.capabilities.length === 0
                    ? <span style={{ color: "#64748b" }}>—</span>
                    : a.capabilities.map((c) => <span key={c} style={css.pill}>{c}</span>)}
                </td>
                <td style={css.td}>
                  {(VALID_TRANSITIONS[a.state] ?? []).map((s) => (
                    <button key={s} style={css.stateBtn} onClick={() => handleStateChange(a.id, s)}>
                      → {s}
                    </button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={css.section}>
        <div style={css.title}>Register Agent</div>
        <form style={css.form} onSubmit={handleRegister} aria-label="Register agent">
          <div>
            <label style={css.label} htmlFor="reg-id">Agent ID</label>
            <input id="reg-id" style={css.input} value={form.id} onChange={(e) => setForm((f) => ({ ...f, id: e.target.value }))} placeholder="agt-001" required />
          </div>
          <div>
            <label style={css.label} htmlFor="reg-name">Name</label>
            <input id="reg-name" style={css.input} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="My Worker" required />
          </div>
          <div>
            <label style={css.label} htmlFor="reg-type">Type</label>
            <select id="reg-type" style={css.select} value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}>
              {AGENT_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label style={css.label} htmlFor="reg-caps">Capabilities (comma-separated)</label>
            <input id="reg-caps" style={css.input} value={capStr} onChange={(e) => setCapStr(e.target.value)} placeholder="fs.read, net.fetch" />
          </div>
          <div>
            <label style={css.label} htmlFor="reg-version">Version</label>
            <input id="reg-version" style={css.input} value={form.version} onChange={(e) => setForm((f) => ({ ...f, version: e.target.value }))} placeholder="1.0.0" required />
          </div>
          <div>
            <label style={css.label} htmlFor="reg-entry">Entrypoint</label>
            <input id="reg-entry" style={css.input} value={form.entrypoint} onChange={(e) => setForm((f) => ({ ...f, entrypoint: e.target.value }))} placeholder="agent.ts" required />
          </div>
          <div style={css.submitRow}>
            <button type="submit" style={css.submit}>Register</button>
            {submitMsg && <span style={css.feedback(submitMsg.ok)}>{submitMsg.text}</span>}
          </div>
        </form>
      </div>
    </div>
  );
}
