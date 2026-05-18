import { useEffect, useRef, useState } from "react";
import { evaluatePolicy, fetchPolicyDecisions } from "../api.ts";
import type { EvaluatePolicyInput, PolicyDecision } from "../api.ts";

const VERDICT_COLOR: Record<string, string> = {
  ALLOW:                "#4ade80",
  DENY:                 "#f87171",
  REQUIRE_USER_APPROVAL: "#facc15",
};

const RISK_COLOR: Record<string, string> = {
  NONE:     "#64748b",
  LOW:      "#4ade80",
  MEDIUM:   "#facc15",
  HIGH:     "#fb923c",
  CRITICAL: "#f87171",
};

const css = {
  twoCol: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "24px" },
  section: { marginBottom: "28px" },
  title: { fontSize: "15px", fontWeight: 600, color: "#e2e8f0", marginBottom: "16px" },
  form: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "10px", padding: "20px", display: "flex" as const, flexDirection: "column" as const, gap: "12px" },
  label: { fontSize: "12px", color: "#94a3b8", display: "block" as const, marginBottom: "4px" },
  input: { width: "100%", background: "#0f1117", border: "1px solid #2d3148", borderRadius: "6px", color: "#e2e8f0", padding: "8px 10px", fontSize: "13px", boxSizing: "border-box" as const },
  submit: { background: "#4f46e5", color: "#fff", border: "none", borderRadius: "6px", padding: "8px 18px", fontSize: "13px", fontWeight: 600, cursor: "pointer" as const, alignSelf: "flex-start" as const },
  result: (v: string) => ({
    background: `${VERDICT_COLOR[v] ?? "#64748b"}18`,
    border: `1px solid ${VERDICT_COLOR[v] ?? "#64748b"}44`,
    borderRadius: "8px",
    padding: "16px",
    marginTop: "12px",
  }),
  verdictLabel: (v: string) => ({ fontSize: "22px", fontWeight: 700, color: VERDICT_COLOR[v] ?? "#e2e8f0" }),
  row: { display: "flex" as const, justifyContent: "space-between" as const, fontSize: "12px", color: "#94a3b8", marginTop: "6px" },
  decisionList: { display: "flex" as const, flexDirection: "column" as const, gap: "8px" },
  decisionItem: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "8px", padding: "12px 14px" },
  badge: (v: string) => ({
    display: "inline-block",
    background: `${VERDICT_COLOR[v] ?? "#64748b"}22`,
    color: VERDICT_COLOR[v] ?? "#64748b",
    borderRadius: "4px",
    padding: "2px 8px",
    fontSize: "11px",
    fontWeight: 600,
    border: `1px solid ${VERDICT_COLOR[v] ?? "#64748b"}44`,
    marginRight: "8px",
  }),
  riskBadge: (r: string) => ({
    display: "inline-block",
    color: RISK_COLOR[r] ?? "#64748b",
    fontSize: "11px",
    fontWeight: 600,
  }),
  meta: { fontSize: "11px", color: "#64748b", marginTop: "4px" },
  empty: { color: "#64748b", fontSize: "13px", padding: "16px 0" },
  loading: { color: "#64748b", fontSize: "14px" },
  error: { color: "#f87171", fontSize: "13px" },
};

const BLANK: EvaluatePolicyInput = { agentId: "", action: "read", capability: "fs.read", resource: "/" };

export function Policy() {
  const [form, setForm] = useState<EvaluatePolicyInput>(BLANK);
  const [result, setResult] = useState<PolicyDecision | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<unknown[]>([]);
  const [loadingDecisions, setLoadingDecisions] = useState(true);
  const submitting = useRef(false);

  useEffect(() => {
    fetchPolicyDecisions()
      .then((r) => setDecisions(r.records))
      .catch(() => setDecisions([]))
      .finally(() => setLoadingDecisions(false));
  }, []);

  async function handleEvaluate(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setEvalError(null);
    setResult(null);
    try {
      const decision = await evaluatePolicy(form);
      setResult(decision);
    } catch (err) {
      setEvalError(String(err));
    } finally {
      submitting.current = false;
    }
  }

  return (
    <div style={css.twoCol}>
      {/* ── Evaluator ── */}
      <div>
        <div style={css.title}>Policy Evaluator</div>
        <form style={css.form} onSubmit={handleEvaluate} aria-label="Evaluate policy">
          {(["agentId", "action", "capability", "resource"] as const).map((field) => (
            <div key={field}>
              <label style={css.label} htmlFor={`pol-${field}`}>{field}</label>
              <input
                id={`pol-${field}`}
                style={css.input}
                value={form[field]}
                onChange={(e) => setForm((f) => ({ ...f, [field]: e.target.value }))}
                required={field === "agentId" || field === "capability"}
              />
            </div>
          ))}
          <button type="submit" style={css.submit}>Evaluate</button>
          {evalError && <p style={css.error}>{evalError}</p>}
        </form>

        {result && (
          <div style={css.result(result.verdict)}>
            <div style={css.verdictLabel(result.verdict)}>{result.verdict}</div>
            <div style={{ ...css.meta, marginTop: "8px" }}>{result.reason}</div>
            <div style={css.row}>
              <span>Risk: <span style={css.riskBadge(result.riskLevel)}>{result.riskLevel}</span></span>
              <span>Agent: {result.agentId}</span>
              <span>Cap: {result.evaluatedCapability}</span>
            </div>
          </div>
        )}
      </div>

      {/* ── Recent decisions ── */}
      <div>
        <div style={css.title}>Persisted Decisions</div>
        {loadingDecisions
          ? <p style={css.loading}>Loading…</p>
          : decisions.length === 0
            ? <p style={css.empty}>No decisions persisted yet.</p>
            : (
              <div style={css.decisionList}>
                {decisions.slice(0, 20).map((d, i) => {
                  const dec = d as PolicyDecision;
                  return (
                    <div key={dec.id ?? i} style={css.decisionItem}>
                      <span style={css.badge(dec.verdict)}>{dec.verdict}</span>
                      <span style={css.riskBadge(dec.riskLevel)}>{dec.riskLevel}</span>
                      <div style={css.meta}>
                        {dec.agentId} · {dec.evaluatedCapability}
                      </div>
                      <div style={{ ...css.meta, color: "#475569" }}>{dec.reason}</div>
                    </div>
                  );
                })}
              </div>
            )}
      </div>
    </div>
  );
}
