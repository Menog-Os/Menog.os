import { useEffect, useState } from "react";
import { fetchEvents } from "../api.ts";
import type { RuntimeEvent } from "../api.ts";

const PRIORITY_COLOR: Record<string, string> = {
  low:      "#64748b",
  normal:   "#818cf8",
  high:     "#facc15",
  critical: "#f87171",
};

const css = {
  timeline: { display: "flex" as const, flexDirection: "column" as const, gap: "1px" },
  item: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "8px", padding: "12px 16px", display: "grid" as const, gridTemplateColumns: "140px 1fr auto", gap: "12px", alignItems: "start" as const },
  ts: { fontSize: "11px", color: "#64748b", fontFamily: "monospace" as const, paddingTop: "2px" },
  type: { fontSize: "13px", fontWeight: 600, color: "#c7d2fe", fontFamily: "monospace" as const },
  source: { fontSize: "11px", color: "#64748b", marginTop: "2px" },
  payload: { fontSize: "11px", color: "#94a3b8", marginTop: "4px", wordBreak: "break-all" as const },
  prio: (p: string) => ({ fontSize: "10px", fontWeight: 700, color: PRIORITY_COLOR[p] ?? "#94a3b8", textTransform: "uppercase" as const, letterSpacing: "0.06em" }),
  empty: { color: "#64748b", fontSize: "14px", padding: "32px 0", textAlign: "center" as const },
  loading: { color: "#64748b", fontSize: "14px" },
  error: { color: "#f87171", fontSize: "14px", padding: "16px", background: "#2a1a1a", borderRadius: "8px" },
  header: { display: "flex" as const, justifyContent: "space-between" as const, alignItems: "center" as const, marginBottom: "16px" },
  title: { fontSize: "15px", fontWeight: 600, color: "#e2e8f0" },
  refreshBtn: { background: "#1e2235", border: "1px solid #2d3148", borderRadius: "6px", color: "#94a3b8", padding: "6px 14px", fontSize: "12px", cursor: "pointer" as const },
};

export function Events() {
  const [events, setEvents] = useState<RuntimeEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  function reload() {
    setLoading(true);
    fetchEvents()
      .then((r) => setEvents([...r.events].reverse()))
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }

  useEffect(reload, []);

  return (
    <div>
      <div style={css.header}>
        <span style={css.title}>Runtime Events</span>
        <button style={css.refreshBtn} onClick={reload}>Refresh</button>
      </div>

      {loading && <p style={css.loading}>Loading events…</p>}
      {error && <p style={css.error}>Error: {error}</p>}

      {!loading && events.length === 0 && (
        <p style={css.empty}>No events in buffer.</p>
      )}

      <div style={css.timeline}>
        {events.map((ev) => (
          <div key={ev.id} style={css.item}>
            <div style={css.ts}>{new Date(ev.timestamp).toLocaleTimeString()}</div>
            <div>
              <div style={css.type}>{ev.type}</div>
              <div style={css.source}>{ev.source}</div>
              {ev.payload != null && (
                <div style={css.payload}>
                  {JSON.stringify(ev.payload).slice(0, 120)}
                </div>
              )}
            </div>
            <div style={css.prio(ev.priority)}>{ev.priority}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
