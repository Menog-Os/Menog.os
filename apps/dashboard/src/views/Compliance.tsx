import { useState, useEffect, useCallback } from "react";
import type {
  ComplianceDiagnostics,
  ComplianceAuditRecord,
  ModelPolicyRule,
  OversightApproval,
  ChainVerifyResult,
  EuRiskTier,
  ComplianceDecision,
} from "../api.ts";
import {
  fetchComplianceStatus,
  fetchComplianceAudit,
  fetchCompliancePolicies,
  fetchOversightApprovals,
  addCompliancePolicy,
  removeCompliancePolicy,
  approveOversight,
  revokeOversight,
  verifyComplianceChain,
  evaluateCompliance,
} from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const s = {
  section: { marginBottom: 32 },
  h2: { fontSize: 16, fontWeight: 700, color: "#c7d2fe", margin: "0 0 16px" },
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
  tile: {
    background: "#1e2235",
    border: "1px solid #2d3148",
    borderRadius: 10,
    padding: "16px 20px",
  },
  grid4: {
    display: "grid" as const,
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: 16,
    marginBottom: 24,
  },
  grid2: {
    display: "grid" as const,
    gridTemplateColumns: "repeat(2, 1fr)",
    gap: 16,
    marginBottom: 24,
  },
  statLabel: { fontSize: 11, color: "#64748b", marginBottom: 4 },
  statValue: { fontSize: 22, fontWeight: 700, color: "#e2e8f0" },
  table: {
    width: "100%" as const,
    borderCollapse: "collapse" as const,
    fontSize: 13,
  },
  th: {
    textAlign: "left" as const,
    padding: "8px 12px",
    color: "#64748b",
    fontWeight: 600,
    borderBottom: "1px solid #2d3148",
    fontSize: 11,
    textTransform: "uppercase" as const,
    letterSpacing: "0.04em",
  },
  td: {
    padding: "9px 12px",
    borderBottom: "1px solid #1a1d27",
    color: "#cbd5e1",
    verticalAlign: "top" as const,
  },
  btn: {
    background: "#312e81",
    color: "#c7d2fe",
    border: "1px solid #4338ca",
    borderRadius: 6,
    padding: "5px 12px",
    fontSize: 12,
    cursor: "pointer" as const,
    fontWeight: 500,
  },
  btnDanger: {
    background: "#450a0a",
    color: "#fca5a5",
    border: "1px solid #7f1d1d",
    borderRadius: 6,
    padding: "5px 12px",
    fontSize: 12,
    cursor: "pointer" as const,
    fontWeight: 500,
  },
  btnSuccess: {
    background: "#052e16",
    color: "#86efac",
    border: "1px solid #14532d",
    borderRadius: 6,
    padding: "5px 12px",
    fontSize: 12,
    cursor: "pointer" as const,
    fontWeight: 500,
  },
  input: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: 6,
    color: "#e2e8f0",
    padding: "6px 10px",
    fontSize: 13,
    width: "100%",
  } as React.CSSProperties,
  select: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: 6,
    color: "#e2e8f0",
    padding: "6px 10px",
    fontSize: 13,
  } as React.CSSProperties,
  formRow: { display: "grid" as const, gridTemplateColumns: "repeat(3, 1fr)", gap: 10, alignItems: "end" },
  formLabel: { fontSize: 11, color: "#64748b", marginBottom: 4 },
  error: { color: "#f87171", fontSize: 12, padding: "8px 0" },
  success: { color: "#86efac", fontSize: 12, padding: "8px 0" },
  badge: (tier: EuRiskTier | string): React.CSSProperties => {
    const colors: Record<string, [string, string]> = {
      unacceptable: ["#7f1d1d", "#fca5a5"],
      high:         ["#7c2d12", "#fdba74"],
      limited:      ["#713f12", "#fde68a"],
      minimal:      ["#052e16", "#86efac"],
    };
    const [bg, fg] = colors[tier] ?? ["#1e2235", "#94a3b8"];
    return { background: bg, color: fg, borderRadius: 4, padding: "2px 7px", fontSize: 11, fontWeight: 600 };
  },
  allowed: (v: boolean): React.CSSProperties => ({
    color: v ? "#86efac" : "#f87171",
    fontWeight: 600,
    fontSize: 12,
  }),
  mono: { fontFamily: "monospace", fontSize: 11, color: "#94a3b8" },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function ts(ms: number) {
  return new Date(ms).toLocaleString();
}

function pct(n: number) {
  return `${(n * 100).toFixed(1)}%`;
}

function RiskBadge({ tier }: { tier: EuRiskTier | string }) {
  return <span style={s.badge(tier)}>{tier}</span>;
}

// ── Overview panel ────────────────────────────────────────────────────────────

function OverviewPanel({ diag }: { diag: ComplianceDiagnostics }) {
  const [chainResult, setChainResult] = useState<ChainVerifyResult | null>(null);
  const [verifying, setVerifying] = useState(false);

  const verify = async () => {
    setVerifying(true);
    try {
      setChainResult(await verifyComplianceChain());
    } finally {
      setVerifying(false);
    }
  };

  const blockRate = diag.totalEvaluations > 0
    ? diag.blockedCount / diag.totalEvaluations
    : 0;

  return (
    <>
      <div style={s.grid4}>
        {[
          { label: "Total Evaluations", value: diag.totalEvaluations },
          { label: "Allowed", value: diag.allowedCount },
          { label: "Blocked", value: diag.blockedCount },
          { label: "Risk Detected", value: diag.riskDetectedCount },
        ].map((t) => (
          <div key={t.label} style={s.tile}>
            <div style={s.statLabel}>{t.label}</div>
            <div style={s.statValue}>{t.value}</div>
          </div>
        ))}
      </div>

      <div style={s.grid4}>
        {[
          { label: "Block Rate", value: pct(blockRate) },
          { label: "Audit Entries", value: diag.auditEntryCount },
          { label: "Chain Length", value: diag.chainLength },
          { label: "Oversight Pending", value: diag.oversightPendingCount },
        ].map((t) => (
          <div key={t.label} style={s.tile}>
            <div style={s.statLabel}>{t.label}</div>
            <div style={s.statValue}>{t.value}</div>
          </div>
        ))}
      </div>

      <div style={{ ...s.tile, marginBottom: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <h3 style={{ ...s.h3, margin: 0 }}>Audit Chain Integrity</h3>
          <button style={s.btn} onClick={verify} disabled={verifying}>
            {verifying ? "Verifying…" : "Verify Chain"}
          </button>
        </div>
        {chainResult && (
          <div>
            <div style={{ marginBottom: 6 }}>
              Status:{" "}
              <span style={s.allowed(chainResult.valid)}>
                {chainResult.valid ? "VALID" : "BROKEN"}
              </span>
              {" — "}{chainResult.chainLength} entries
            </div>
            {chainResult.brokenAtId && (
              <div style={s.error}>Chain broken at entry: <span style={s.mono}>{chainResult.brokenAtId}</span></div>
            )}
            {chainResult.firstEntryId && (
              <div style={s.mono}>First: {chainResult.firstEntryId}</div>
            )}
            {chainResult.lastEntryId && (
              <div style={s.mono}>Last: {chainResult.lastEntryId}</div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

// ── Evaluate panel ────────────────────────────────────────────────────────────

function EvaluatePanel() {
  const [modelId, setModelId] = useState("bonsai-8b");
  const [agentId, setAgentId] = useState("agent-001");
  const [agentType, setAgentType] = useState("WORKER");
  const [taskType, setTaskType] = useState("general");
  const [promptText, setPromptText] = useState("");
  const [result, setResult] = useState<ComplianceDecision | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true);
    setErr("");
    setResult(null);
    try {
      const r = await evaluateCompliance({
        modelId,
        agentId,
        agentType: agentType as "ORCHESTRATOR" | "GATEWAY" | "WORKER" | "OBSERVER",
        taskType: taskType as "general" | "coding" | "reasoning" | "summarization" | "embedding" | "tts",
        promptText: promptText || undefined,
      });
      setResult(r);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div style={{ ...s.tile, marginBottom: 20 }}>
        <h3 style={s.h3}>Evaluate Request</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
          <div>
            <div style={s.formLabel}>Model ID</div>
            <select style={s.select} value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="bonsai-8b">bonsai-8b</option>
              <option value="bonsai-4b">bonsai-4b</option>
              <option value="bonsai-1b7">bonsai-1b7</option>
            </select>
          </div>
          <div>
            <div style={s.formLabel}>Agent ID</div>
            <input style={s.input} value={agentId} onChange={(e) => setAgentId(e.target.value)} />
          </div>
          <div>
            <div style={s.formLabel}>Agent Type</div>
            <select style={s.select} value={agentType} onChange={(e) => setAgentType(e.target.value)}>
              {["ORCHESTRATOR", "GATEWAY", "WORKER", "OBSERVER"].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <div style={s.formLabel}>Task Type</div>
            <select style={s.select} value={taskType} onChange={(e) => setTaskType(e.target.value)}>
              {["general", "coding", "reasoning", "summarization", "embedding", "tts"].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <div style={s.formLabel}>Prompt Text (optional — used for risk analysis)</div>
          <textarea
            style={{ ...s.input, height: 72, resize: "vertical" }}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            placeholder="Enter prompt text for risk analysis…"
          />
        </div>
        <button style={s.btn} onClick={run} disabled={loading}>
          {loading ? "Evaluating…" : "Run Evaluation"}
        </button>
        {err && <div style={s.error}>{err}</div>}
      </div>

      {result && (
        <div style={s.tile}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
            <h3 style={{ ...s.h3, margin: 0 }}>Result</h3>
            <span style={s.allowed(result.allowed)}>{result.allowed ? "ALLOWED" : "BLOCKED"}</span>
            <RiskBadge tier={result.classification.tier} />
          </div>
          {result.blockReason && (
            <div style={{ ...s.error, marginBottom: 12 }}>Block reason: {result.blockReason}</div>
          )}
          <div style={s.grid2}>
            <div>
              <div style={s.h3}>Risk Classification</div>
              <div style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.8 }}>
                <div>Composite score: <strong style={{ color: "#e2e8f0" }}>{result.classification.score.toFixed(3)}</strong></div>
                <div>Model capability: {result.classification.components.modelCapability.toFixed(2)}</div>
                <div>Task type: {result.classification.components.taskType.toFixed(2)}</div>
                <div>Prompt flags: {result.classification.components.promptFlags.toFixed(2)}</div>
                <div>Agent type: {result.classification.components.agentType.toFixed(2)}</div>
                {result.classification.flags.length > 0 && (
                  <div>Flags: {result.classification.flags.join(", ")}</div>
                )}
              </div>
            </div>
            <div>
              <div style={s.h3}>Policy & Oversight</div>
              <div style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.8 }}>
                <div>Policy: <span style={s.allowed(result.policyEval.allowed)}>{result.policyEval.allowed ? "allowed" : "denied"}</span></div>
                <div>Rule: {result.policyEval.matchedRuleId ?? "wildcard"}</div>
                <div>Reason: {result.policyEval.reason}</div>
                <div>Oversight: <strong style={{ color: "#e2e8f0" }}>{result.oversight.type}</strong></div>
                {result.oversight.approvalId && (
                  <div>Approval ID: <span style={s.mono}>{result.oversight.approvalId}</span></div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ── Policies panel ────────────────────────────────────────────────────────────

function PoliciesPanel() {
  const [rules, setRules] = useState<ModelPolicyRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [modelId, setModelId] = useState("bonsai-8b");
  const [maxRisk, setMaxRisk] = useState<EuRiskTier>("high");
  const [oversight, setOversight] = useState(false);
  const [addErr, setAddErr] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetchCompliancePolicies();
      setRules(r.rules);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    setAddErr("");
    try {
      await addCompliancePolicy({ modelId, maxRiskTier: maxRisk, requiresHumanOversight: oversight });
      await load();
    } catch (e: unknown) {
      setAddErr(e instanceof Error ? e.message : "Error");
    }
  };

  const remove = async (id: string) => {
    await removeCompliancePolicy(id).catch(() => null);
    await load();
  };

  return (
    <>
      <div style={{ ...s.tile, marginBottom: 20 }}>
        <h3 style={s.h3}>Add Policy Rule</h3>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto", gap: 10, alignItems: "end" }}>
          <div>
            <div style={s.formLabel}>Model ID (or wildcard)</div>
            <input style={s.input} value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder="bonsai-8b" />
          </div>
          <div>
            <div style={s.formLabel}>Max Risk Tier</div>
            <select style={s.select} value={maxRisk} onChange={(e) => setMaxRisk(e.target.value as EuRiskTier)}>
              {(["unacceptable", "high", "limited", "minimal"] as EuRiskTier[]).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <div style={s.formLabel}>Requires Oversight</div>
            <select style={s.select} value={String(oversight)} onChange={(e) => setOversight(e.target.value === "true")}>
              <option value="false">No</option>
              <option value="true">Yes</option>
            </select>
          </div>
          <button style={s.btn} onClick={add}>Add Rule</button>
        </div>
        {addErr && <div style={s.error}>{addErr}</div>}
      </div>

      <div style={s.tile}>
        {loading ? (
          <div style={{ color: "#64748b" }}>Loading…</div>
        ) : err ? (
          <div style={s.error}>{err}</div>
        ) : (
          <table style={s.table}>
            <thead>
              <tr>
                {["Model", "Max Tier", "Denied Tasks", "Restrictions", "Oversight", "Created", ""].map((h) => (
                  <th key={h} style={s.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td style={s.td}><span style={s.mono}>{r.modelId}</span></td>
                  <td style={s.td}><RiskBadge tier={r.maxRiskTier} /></td>
                  <td style={s.td}>{r.deniedTaskTypes.join(", ") || "—"}</td>
                  <td style={s.td}>{r.runtimeRestrictions.join(", ") || "—"}</td>
                  <td style={s.td}>{r.requiresHumanOversight ? "Yes" : "No"}</td>
                  <td style={s.td}>{ts(r.createdAt)}</td>
                  <td style={s.td}>
                    <button style={s.btnDanger} onClick={() => void remove(r.id)}>Remove</button>
                  </td>
                </tr>
              ))}
              {rules.length === 0 && (
                <tr><td colSpan={7} style={{ ...s.td, color: "#64748b", textAlign: "center" }}>No custom rules</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ── Audit trail panel ─────────────────────────────────────────────────────────

function AuditPanel() {
  const [records, setRecords] = useState<ComplianceAuditRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetchComplianceAudit()
      .then((r) => setRecords(r.records))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "Error"))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div style={s.tile}>
      {loading ? (
        <div style={{ color: "#64748b" }}>Loading…</div>
      ) : err ? (
        <div style={s.error}>{err}</div>
      ) : (
        <table style={s.table}>
          <thead>
            <tr>
              {["#", "Time", "Event", "Model", "Agent", "Task", "Risk", "Decision", "Chain Hash"].map((h) => (
                <th key={h} style={s.th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map((r) => (
              <tr key={r.id}>
                <td style={s.td}>{r.sequenceId}</td>
                <td style={s.td}>{ts(r.timestamp)}</td>
                <td style={s.td}><span style={s.mono}>{r.eventType}</span></td>
                <td style={s.td}><span style={s.mono}>{r.modelId}</span></td>
                <td style={s.td}><span style={s.mono}>{r.agentId}</span></td>
                <td style={s.td}>{r.taskType}</td>
                <td style={s.td}><RiskBadge tier={r.riskTier} /></td>
                <td style={s.td}><span style={s.allowed(r.allowed)}>{r.allowed ? "ALLOW" : "BLOCK"}</span></td>
                <td style={s.td}><span style={s.mono}>{r.chainHash.slice(0, 8)}…</span></td>
              </tr>
            ))}
            {records.length === 0 && (
              <tr><td colSpan={9} style={{ ...s.td, color: "#64748b", textAlign: "center" }}>No audit records</td></tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Oversight panel ───────────────────────────────────────────────────────────

function OversightPanel() {
  const [approvals, setApprovals] = useState<OversightApproval[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [modelId, setModelId] = useState("bonsai-8b");
  const [agentId, setAgentId] = useState("agent-001");
  const [taskType, setTaskType] = useState("general");
  const [approvedBy, setApprovedBy] = useState("operator");
  const [addMsg, setAddMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetchOversightApprovals();
      setApprovals(r.approvals);
      setPendingCount(r.pendingCount);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const grant = async () => {
    setAddMsg("");
    try {
      const r = await approveOversight(modelId, agentId, taskType, approvedBy);
      setAddMsg(`Approved: ${r.approvalId} (expires ${ts(r.expiresAt)})`);
      await load();
    } catch (e: unknown) {
      setAddMsg(e instanceof Error ? e.message : "Error");
    }
  };

  const revoke = async (approvalId: string) => {
    await revokeOversight(approvalId).catch(() => null);
    await load();
  };

  return (
    <>
      <div style={{ ...s.grid2, marginBottom: 20 }}>
        <div style={s.tile}>
          <div style={s.statLabel}>Active Approvals</div>
          <div style={s.statValue}>{approvals.filter((a) => !a.revoked).length}</div>
        </div>
        <div style={s.tile}>
          <div style={s.statLabel}>Oversight Pending (no approval)</div>
          <div style={s.statValue}>{pendingCount}</div>
        </div>
      </div>

      <div style={{ ...s.tile, marginBottom: 20 }}>
        <h3 style={s.h3}>Grant Human Oversight Approval</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr auto", gap: 10, alignItems: "end" }}>
          <div>
            <div style={s.formLabel}>Model ID</div>
            <select style={s.select} value={modelId} onChange={(e) => setModelId(e.target.value)}>
              {["bonsai-8b", "bonsai-4b", "bonsai-1b7"].map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
          <div>
            <div style={s.formLabel}>Agent ID</div>
            <input style={s.input} value={agentId} onChange={(e) => setAgentId(e.target.value)} />
          </div>
          <div>
            <div style={s.formLabel}>Task Type</div>
            <select style={s.select} value={taskType} onChange={(e) => setTaskType(e.target.value)}>
              {["general", "coding", "reasoning", "summarization", "embedding", "tts"].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <div style={s.formLabel}>Approved By</div>
            <input style={s.input} value={approvedBy} onChange={(e) => setApprovedBy(e.target.value)} />
          </div>
          <button style={s.btnSuccess} onClick={grant}>Approve</button>
        </div>
        {addMsg && <div style={{ ...s.success, marginTop: 8 }}>{addMsg}</div>}
      </div>

      <div style={s.tile}>
        {loading ? (
          <div style={{ color: "#64748b" }}>Loading…</div>
        ) : err ? (
          <div style={s.error}>{err}</div>
        ) : (
          <table style={s.table}>
            <thead>
              <tr>
                {["Approval ID", "Model", "Agent", "Task", "Approved By", "Expires", "Status", ""].map((h) => (
                  <th key={h} style={s.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {approvals.map((a) => (
                <tr key={a.approvalId}>
                  <td style={s.td}><span style={s.mono}>{a.approvalId.slice(0, 12)}…</span></td>
                  <td style={s.td}><span style={s.mono}>{a.modelId}</span></td>
                  <td style={s.td}><span style={s.mono}>{a.agentId}</span></td>
                  <td style={s.td}>{a.taskType}</td>
                  <td style={s.td}>{a.approvedBy}</td>
                  <td style={s.td}>{ts(a.expiresAt)}</td>
                  <td style={s.td}>
                    {a.revoked
                      ? <span style={{ color: "#f87171", fontSize: 12 }}>Revoked</span>
                      : a.expiresAt < Date.now()
                        ? <span style={{ color: "#94a3b8", fontSize: 12 }}>Expired</span>
                        : <span style={{ color: "#86efac", fontSize: 12 }}>Active</span>
                    }
                  </td>
                  <td style={s.td}>
                    {!a.revoked && (
                      <button style={s.btnDanger} onClick={() => void revoke(a.approvalId)}>Revoke</button>
                    )}
                  </td>
                </tr>
              ))}
              {approvals.length === 0 && (
                <tr><td colSpan={8} style={{ ...s.td, color: "#64748b", textAlign: "center" }}>No approvals</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ── Root ──────────────────────────────────────────────────────────────────────

type Tab = "overview" | "evaluate" | "policies" | "audit" | "oversight";

const TABS: { id: Tab; label: string }[] = [
  { id: "overview",  label: "Overview" },
  { id: "evaluate",  label: "Evaluate" },
  { id: "policies",  label: "Policies" },
  { id: "audit",     label: "Audit Trail" },
  { id: "oversight", label: "Oversight" },
];

export function Compliance() {
  const [tab, setTab] = useState<Tab>("overview");
  const [diag, setDiag] = useState<ComplianceDiagnostics | null>(null);
  const [diagErr, setDiagErr] = useState("");

  useEffect(() => {
    const load = () => {
      fetchComplianceStatus()
        .then(setDiag)
        .catch((e: unknown) => setDiagErr(e instanceof Error ? e.message : "Error"));
    };
    load();
    const id = setInterval(load, 10_000);
    return () => clearInterval(id);
  }, []);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, marginBottom: 20 }}>
        <h2 style={{ ...s.h2, margin: 0 }}>AI Compliance Engine</h2>
        <span style={{ fontSize: 12, color: "#64748b" }}>EU AI Act — Regulation (EU) 2024/1689</span>
      </div>

      {diagErr && <div style={s.error}>{diagErr}</div>}

      <div style={s.tabs}>
        {TABS.map((t) => (
          <button key={t.id} style={s.tab(tab === t.id)} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview"  && diag && <OverviewPanel diag={diag} />}
      {tab === "overview"  && !diag && !diagErr && <div style={{ color: "#64748b" }}>Loading…</div>}
      {tab === "evaluate"  && <EvaluatePanel />}
      {tab === "policies"  && <PoliciesPanel />}
      {tab === "audit"     && <AuditPanel />}
      {tab === "oversight" && <OversightPanel />}
    </div>
  );
}
