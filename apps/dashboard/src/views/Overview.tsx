import { useEffect, useState } from "react";
import { fetchStatus } from "../api.ts";
import type { RuntimeStatus } from "../api.ts";

const STATE_COLOR: Record<string, string> = {
  running:  "#4ade80",
  booting:  "#facc15",
  degraded: "#fb923c",
  stopping: "#fb923c",
  stopped:  "#64748b",
  error:    "#f87171",
};

const css = {
  grid: { display: "grid" as const, gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "16px", marginBottom: "28px" },
  card: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "10px", padding: "20px" },
  cardLabel: { fontSize: "11px", fontWeight: 600, color: "#64748b", textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: "8px" },
  cardValue: { fontSize: "28px", fontWeight: 700, color: "#e2e8f0" },
  badge: (state: string) => ({
    display: "inline-block",
    background: `${STATE_COLOR[state] ?? "#64748b"}22`,
    color: STATE_COLOR[state] ?? "#64748b",
    border: `1px solid ${STATE_COLOR[state] ?? "#64748b"}55`,
    borderRadius: "20px",
    padding: "3px 12px",
    fontSize: "13px",
    fontWeight: 600,
  }),
  subTable: { width: "100%", borderCollapse: "collapse" as const, marginTop: "12px" },
  th: { textAlign: "left" as const, fontSize: "11px", color: "#64748b", fontWeight: 600, padding: "6px 12px", borderBottom: "1px solid #2d3148" },
  td: { padding: "8px 12px", fontSize: "13px", borderBottom: "1px solid #1e2235" },
  section: { marginTop: "28px" },
  sectionTitle: { fontSize: "13px", fontWeight: 600, color: "#94a3b8", marginBottom: "12px" },
  loading: { color: "#64748b", fontSize: "14px" },
  error: { color: "#f87171", fontSize: "14px", padding: "16px", background: "#2a1a1a", borderRadius: "8px" },
  healthDot: (s: string) => ({
    display: "inline-block",
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    background: s === "HEALTHY" ? "#4ade80" : s === "FAILED" ? "#f87171" : "#facc15",
    marginRight: "8px",
  }),
};

export function Overview() {
  const [status, setStatus] = useState<RuntimeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchStatus()
      .then(setStatus)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <p style={css.loading}>Loading runtime status…</p>;
  if (error) return <p style={css.error}>Error: {error}</p>;
  if (!status) return <p style={css.loading}>No status available.</p>;

  const uptime = status.uptimeMs != null
    ? `${Math.floor(status.uptimeMs / 1000)}s`
    : "—";

  return (
    <div>
      <div style={css.grid}>
        <div style={css.card}>
          <div style={css.cardLabel}>State</div>
          <div><span style={css.badge(status.state)}>{status.state}</span></div>
        </div>
        <div style={css.card}>
          <div style={css.cardLabel}>Version</div>
          <div style={{ ...css.cardValue, fontSize: "20px" }}>{status.version}</div>
        </div>
        <div style={css.card}>
          <div style={css.cardLabel}>Agents</div>
          <div style={css.cardValue}>{status.agentCount}</div>
        </div>
        <div style={css.card}>
          <div style={css.cardLabel}>Events (buffered)</div>
          <div style={css.cardValue}>{status.eventCount}</div>
        </div>
        <div style={css.card}>
          <div style={css.cardLabel}>Uptime</div>
          <div style={{ ...css.cardValue, fontSize: "20px" }}>{uptime}</div>
        </div>
      </div>

      <div style={css.section}>
        <div style={css.sectionTitle}>Subsystems</div>
        {status.subsystems.length === 0
          ? <p style={css.loading}>No subsystems reported.</p>
          : (
            <table style={css.subTable}>
              <thead>
                <tr>
                  <th style={css.th}>Name</th>
                  <th style={css.th}>Status</th>
                  <th style={css.th}>Initialised</th>
                </tr>
              </thead>
              <tbody>
                {status.subsystems.map((s) => (
                  <tr key={s.name}>
                    <td style={css.td}>{s.name}</td>
                    <td style={css.td}>
                      <span style={css.healthDot(s.status)} />
                      {s.status}
                    </td>
                    <td style={{ ...css.td, color: "#64748b", fontSize: "12px" }}>
                      {s.initialisedAt ? new Date(s.initialisedAt).toLocaleTimeString() : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>
    </div>
  );
}
