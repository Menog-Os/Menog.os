import { useEffect, useState } from "react";
import { fetchAudit } from "../api.ts";
import type { AuditRecord } from "../api.ts";

const DECISION_COLOR: Record<string, string> = {
  ALLOW:                "#4ade80",
  DENY:                 "#f87171",
  REQUIRE_USER_APPROVAL: "#facc15",
  INFO:                 "#818cf8",
};

const css = {
  list: { display: "flex" as const, flexDirection: "column" as const, gap: "8px" },
  item: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "8px", padding: "14px 16px" },
  row1: { display: "flex" as const, gap: "12px", alignItems: "center" as const, marginBottom: "6px" },
  badge: (d: string) => ({
    display: "inline-block",
    background: `${DECISION_COLOR[d.toUpperCase()] ?? "#64748b"}22`,
    color: DECISION_COLOR[d.toUpperCase()] ?? "#64748b",
    borderRadius: "4px",
    padding: "2px 8px",
    fontSize: "11px",
    fontWeight: 700,
    border: `1px solid ${DECISION_COLOR[d.toUpperCase()] ?? "#64748b"}44`,
    flexShrink: 0,
  }),
  action: { fontSize: "13px", fontWeight: 600, color: "#c7d2fe", fontFamily: "monospace" as const },
  actor: { fontSize: "12px", color: "#94a3b8" },
  resource: { fontSize: "12px", color: "#64748b", fontFamily: "monospace" as const, marginLeft: "auto" },
  reason: { fontSize: "12px", color: "#94a3b8", marginBottom: "8px" },
  hashes: { display: "flex" as const, gap: "12px", flexWrap: "wrap" as const },
  hash: { fontSize: "10px", color: "#475569", fontFamily: "monospace" as const, background: "#0f1117", borderRadius: "4px", padding: "2px 6px" },
  ts: { fontSize: "11px", color: "#64748b" },
  header: { display: "flex" as const, justifyContent: "space-between" as const, alignItems: "center" as const, marginBottom: "16px" },
  title: { fontSize: "15px", fontWeight: 600, color: "#e2e8f0" },
  immutableNote: { fontSize: "11px", color: "#475569", fontStyle: "italic" as const },
  empty: { color: "#64748b", fontSize: "14px", padding: "32px 0", textAlign: "center" as const },
  loading: { color: "#64748b", fontSize: "14px" },
  error: { color: "#f87171", fontSize: "14px", padding: "16px", background: "#2a1a1a", borderRadius: "8px" },
};

export function Audit() {
  const [records, setRecords] = useState<AuditRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchAudit()
      .then((r) => setRecords([...r.records].reverse()))
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div>
      <div style={css.header}>
        <span style={css.title}>Audit Log</span>
        <span style={css.immutableNote}>Immutable — no edits or deletes</span>
      </div>

      {loading && <p style={css.loading}>Loading audit records…</p>}
      {error && <p style={css.error}>Error: {error}</p>}

      {!loading && records.length === 0 && (
        <p style={css.empty}>No audit records yet.</p>
      )}

      <div style={css.list}>
        {records.map((r) => (
          <div key={r.id} style={css.item}>
            <div style={css.row1}>
              <span style={css.badge(r.decision)}>{r.decision}</span>
              <span style={css.action}>{r.action}</span>
              <span style={css.actor}>{r.actor}</span>
              <span style={css.resource}>{r.resource}</span>
            </div>
            {r.reason && <div style={css.reason}>{r.reason}</div>}
            <div style={css.hashes}>
              <span style={css.hash}>payload: {r.payloadHash?.slice(0, 20)}…</span>
              <span style={css.hash}>prev: {r.previousHash?.slice(0, 20)}…</span>
              <span style={{ ...css.ts, marginLeft: "auto" }}>
                {new Date(r.timestamp).toLocaleString()}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
