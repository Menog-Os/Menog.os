import { useState, useEffect, useCallback } from "react";
import {
  fetchFederationStatus,
  fetchFederationPeers,
  registerFederationPeer,
  removeFederationPeer,
  setFederationTrust,
  removeFederationTrust,
  fetchTrustEdges,
  enableFederation,
  disableFederation,
  fetchFederationRoutingStats,
  fetchNetworkModelInventory,
  fetchContextSyncHistory,
  fetchContextSyncPolicy,
  updateContextSyncPolicy,
  updatePeerHealth,
} from "../api.ts";
import type {
  FederationDiagnostics,
  FederationPeer,
  TrustEdge,
  RouterStats,
  NetworkInventory,
  ContextSyncHistory,
  ContextSyncPolicy,
} from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const c = {
  section: { marginBottom: "28px" } as React.CSSProperties,
  title: {
    fontSize: "13px", fontWeight: 600, color: "#94a3b8",
    textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: "12px",
  } as React.CSSProperties,
  card: {
    background: "#1a1d27", border: "1px solid #2d3148",
    borderRadius: "8px", padding: "16px", marginBottom: "10px",
  } as React.CSSProperties,
  grid3: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px", marginBottom: "16px" } as React.CSSProperties,
  grid4: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px", marginBottom: "16px" } as React.CSSProperties,
  stat: {
    background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "8px",
    padding: "14px 16px", display: "flex", flexDirection: "column" as const, gap: "4px",
  } as React.CSSProperties,
  statLabel: { fontSize: "11px", color: "#64748b", textTransform: "uppercase" as const, letterSpacing: "0.06em" },
  statValue: { fontSize: "22px", fontWeight: 700, color: "#e2e8f0" },
  badge: (color: string) => ({
    display: "inline-block", padding: "2px 8px", borderRadius: "4px",
    fontSize: "11px", fontWeight: 600, background: color + "22", color,
  }) as React.CSSProperties,
  input: {
    background: "#0f1117", border: "1px solid #2d3148", borderRadius: "6px",
    padding: "7px 10px", color: "#e2e8f0", fontSize: "13px", width: "100%", boxSizing: "border-box" as const,
  } as React.CSSProperties,
  btn: {
    background: "#312e81", color: "#c7d2fe", border: "none", borderRadius: "6px",
    padding: "7px 16px", fontSize: "12px", cursor: "pointer", fontWeight: 500,
  } as React.CSSProperties,
  btnDanger: {
    background: "#450a0a", color: "#fca5a5", border: "none", borderRadius: "6px",
    padding: "5px 10px", fontSize: "11px", cursor: "pointer",
  } as React.CSSProperties,
  btnGreen: {
    background: "#052e16", color: "#86efac", border: "none", borderRadius: "6px",
    padding: "7px 16px", fontSize: "12px", cursor: "pointer", fontWeight: 500,
  } as React.CSSProperties,
  mono: { fontFamily: "monospace", fontSize: "11px", color: "#64748b" } as React.CSSProperties,
  err: { color: "#f87171", fontSize: "13px" } as React.CSSProperties,
  row: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderBottom: "1px solid #1e2235" } as React.CSSProperties,
};

const TRUST_COLORS: Record<string, string> = {
  none: "#64748b", low: "#fbbf24", medium: "#60a5fa", high: "#34d399", full: "#a78bfa",
};

function statusColor(s: string): string {
  if (s === "reachable") return "#34d399";
  if (s === "unreachable") return "#f87171";
  if (s === "degraded") return "#fbbf24";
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

// ── Overview Panel ────────────────────────────────────────────────────────────

function OverviewPanel({ diag, onToggle }: { diag: FederationDiagnostics; onToggle: () => void }) {
  return (
    <section style={c.section}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
        <div style={c.title}>Federation Overview</div>
        <button
          style={diag.enabled ? c.btnDanger : c.btnGreen}
          onClick={onToggle}
        >
          {diag.enabled ? "Disable Federation" : "Enable Federation"}
        </button>
      </div>

      <div style={c.grid4}>
        <div style={c.stat}>
          <span style={c.statLabel}>Status</span>
          <span style={{ ...c.statValue, fontSize: "16px", color: diag.enabled ? "#34d399" : "#64748b" }}>
            {diag.enabled ? (diag.offlineMode ? "Offline" : "Active") : "Disabled"}
          </span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Peers</span>
          <span style={c.statValue}>{diag.peerCount}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Reachable</span>
          <span style={{ ...c.statValue, color: diag.reachablePeers > 0 ? "#34d399" : "#64748b" }}>
            {diag.reachablePeers}
          </span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Trust Edges</span>
          <span style={c.statValue}>{diag.trustEdgeCount}</span>
        </div>
      </div>

      <div style={c.card}>
        <div style={{ display: "flex", gap: "20px", fontSize: "12px", color: "#64748b" }}>
          <span>Node ID: <span style={c.mono}>{diag.localPeerId}</span></span>
          <span>Name: <span style={{ color: "#c7d2fe" }}>{diag.localPeerName}</span></span>
          <span>Mode: <span style={{ color: diag.offlineMode ? "#fbbf24" : "#34d399" }}>{diag.offlineMode ? "offline-first" : "federated"}</span></span>
        </div>
      </div>

      {/* Router summary */}
      <div style={{ ...c.card, padding: "12px 16px" }}>
        <div style={{ fontSize: "12px", color: "#94a3b8", marginBottom: "6px", fontWeight: 600 }}>Routing</div>
        <div style={{ display: "flex", gap: "24px", fontSize: "12px", color: "#64748b" }}>
          <span>Total: <span style={{ color: "#e2e8f0" }}>{diag.routerStats.totalRequests}</span></span>
          <span>Local: <span style={{ color: "#34d399" }}>{diag.routerStats.localRoutes}</span></span>
          <span>Federated: <span style={{ color: "#60a5fa" }}>{diag.routerStats.federatedRoutes}</span></span>
          <span>Fallback: <span style={{ color: "#fbbf24" }}>{diag.routerStats.fallbackRoutes}</span></span>
          <span>Unavailable: <span style={{ color: "#f87171" }}>{diag.routerStats.unavailableRoutes}</span></span>
          <span>Rate: <span style={{ color: "#a5b4fc" }}>{(diag.routerStats.federationRate * 100).toFixed(1)}%</span></span>
        </div>
      </div>
    </section>
  );
}

// ── Peers Panel ───────────────────────────────────────────────────────────────

function PeersPanel({
  peers,
  onRemove,
  onHealthUpdate,
  onRefresh,
}: {
  peers: FederationPeer[];
  onRemove: (id: string) => void;
  onHealthUpdate: (id: string, status: string) => void;
  onRefresh: () => void;
}) {
  const [form, setForm] = useState({ name: "", address: "192.168.1.", port: "7700" });
  const [registering, setRegistering] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleRegister() {
    setRegistering(true);
    setErr(null);
    try {
      await registerFederationPeer({
        name: form.name,
        address: form.address,
        port: parseInt(form.port, 10),
        discoveryMethod: "manual",
      });
      setForm({ name: "", address: "192.168.1.", port: "7700" });
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRegistering(false);
    }
  }

  return (
    <section style={c.section}>
      <div style={c.title}>Peers</div>

      {/* Register form */}
      <div style={{ ...c.card, background: "#12151f" }}>
        <div style={{ fontSize: "12px", color: "#94a3b8", marginBottom: "10px", fontWeight: 600 }}>Register Peer</div>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 2fr 1fr auto", gap: "8px", alignItems: "end" }}>
          <div>
            <div style={{ fontSize: "11px", color: "#475569", marginBottom: "4px" }}>Name</div>
            <input style={c.input} value={form.name} placeholder="my-other-node" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <div style={{ fontSize: "11px", color: "#475569", marginBottom: "4px" }}>Address</div>
            <input style={c.input} value={form.address} placeholder="192.168.1.10" onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </div>
          <div>
            <div style={{ fontSize: "11px", color: "#475569", marginBottom: "4px" }}>Port</div>
            <input style={c.input} value={form.port} placeholder="7700" onChange={(e) => setForm({ ...form, port: e.target.value })} />
          </div>
          <button style={c.btn} onClick={() => void handleRegister()} disabled={registering || !form.name || !form.address}>
            {registering ? "Adding…" : "Add"}
          </button>
        </div>
        {err && <div style={{ ...c.err, marginTop: "6px" }}>{err}</div>}
      </div>

      {peers.length === 0 ? (
        <div style={{ color: "#475569", fontSize: "13px" }}>No peers registered. Add one above.</div>
      ) : (
        peers.map((p) => (
          <div key={p.id} style={c.card}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
              <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                <span style={{ fontWeight: 600, color: "#e2e8f0" }}>{p.name}</span>
                <span style={c.badge(statusColor(p.status))}>{p.status}</span>
                <span style={c.mono}>{p.address}:{p.port}</span>
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                <button style={{ ...c.btnGreen, padding: "4px 8px", fontSize: "11px" }}
                  onClick={() => onHealthUpdate(p.id, "reachable")}>Mark Reachable</button>
                <button style={{ ...c.btn, padding: "4px 8px", fontSize: "11px", background: "#1e293b" }}
                  onClick={() => onHealthUpdate(p.id, "unreachable")}>Unreachable</button>
                <button style={c.btnDanger} onClick={() => onRemove(p.id)}>Remove</button>
              </div>
            </div>
            <div style={{ display: "flex", gap: "20px", fontSize: "12px", color: "#64748b" }}>
              <span>v{p.runtimeVersion}</span>
              {p.latencyMs !== null && <span>{p.latencyMs}ms</span>}
              <span>seen {ago(p.lastSeenAt)}</span>
              {p.capabilities.modelIds.length > 0 && (
                <span>models: {p.capabilities.modelIds.join(", ")}</span>
              )}
              <span>✓ {p.successCount} / ✗ {p.failureCount}</span>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

// ── Trust Graph Panel ─────────────────────────────────────────────────────────

function TrustPanel({
  peers,
  edges,
  onSetTrust,
  onRemoveTrust,
}: {
  peers: FederationPeer[];
  edges: TrustEdge[];
  onSetTrust: (peerId: string, level: string, reason: string) => void;
  onRemoveTrust: (peerId: string) => void;
}) {
  const [form, setForm] = useState({ peerId: "", level: "medium", reason: "" });

  return (
    <section style={c.section}>
      <div style={c.title}>Trust Graph</div>

      <div style={{ ...c.card, background: "#12151f" }}>
        <div style={{ fontSize: "12px", color: "#94a3b8", marginBottom: "10px", fontWeight: 600 }}>Set Trust</div>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 2fr auto", gap: "8px", alignItems: "end" }}>
          <div>
            <div style={{ fontSize: "11px", color: "#475569", marginBottom: "4px" }}>Peer</div>
            <select style={c.input} value={form.peerId} onChange={(e) => setForm({ ...form, peerId: e.target.value })}>
              <option value="">— select peer —</option>
              {peers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div>
            <div style={{ fontSize: "11px", color: "#475569", marginBottom: "4px" }}>Level</div>
            <select style={c.input} value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
              {["none", "low", "medium", "high", "full"].map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          <div>
            <div style={{ fontSize: "11px", color: "#475569", marginBottom: "4px" }}>Reason</div>
            <input style={c.input} value={form.reason} placeholder="optional reason" onChange={(e) => setForm({ ...form, reason: e.target.value })} />
          </div>
          <button style={c.btn} disabled={!form.peerId} onClick={() => { onSetTrust(form.peerId, form.level, form.reason); setForm({ peerId: "", level: "medium", reason: "" }); }}>
            Set
          </button>
        </div>
      </div>

      {edges.length === 0 ? (
        <div style={{ color: "#475569", fontSize: "13px" }}>No trust edges established.</div>
      ) : (
        edges.map((e) => (
          <div key={e.id} style={{ ...c.card, padding: "10px 16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
                <span style={c.badge(TRUST_COLORS[e.level] ?? "#64748b")}>{e.level}</span>
                <span style={c.mono}>→ {e.toPeerId}</span>
                <span style={{ fontSize: "12px", color: "#475569" }}>score: {e.score.toFixed(2)}</span>
                {e.reason && <span style={{ fontSize: "11px", color: "#334155" }}>{e.reason}</span>}
              </div>
              <button style={c.btnDanger} onClick={() => onRemoveTrust(e.toPeerId)}>Revoke</button>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

// ── Routing Stats ─────────────────────────────────────────────────────────────

function RoutingStatsPanel({ stats }: { stats: RouterStats }) {
  const barW = (n: number) => stats.totalRequests > 0
    ? `${Math.round((n / stats.totalRequests) * 100)}%` : "0%";

  return (
    <section style={c.section}>
      <div style={c.title}>Routing Statistics</div>
      <div style={c.grid4}>
        {[
          { label: "Total", value: stats.totalRequests, color: "#e2e8f0" },
          { label: "Local", value: stats.localRoutes, color: "#34d399" },
          { label: "Federated", value: stats.federatedRoutes, color: "#60a5fa" },
          { label: "Federation Rate", value: `${(stats.federationRate * 100).toFixed(1)}%`, color: "#a5b4fc" },
        ].map(({ label, value, color }) => (
          <div key={label} style={c.stat}>
            <span style={c.statLabel}>{label}</span>
            <span style={{ ...c.statValue, color, fontSize: "18px" }}>{value}</span>
          </div>
        ))}
      </div>

      {/* Per-route breakdown bar */}
      <div style={c.card}>
        <div style={{ display: "flex", height: "10px", borderRadius: "5px", overflow: "hidden", gap: "2px" }}>
          {[
            { count: stats.localRoutes, color: "#34d399" },
            { count: stats.federatedRoutes, color: "#60a5fa" },
            { count: stats.fallbackRoutes, color: "#fbbf24" },
            { count: stats.unavailableRoutes, color: "#f87171" },
          ].filter((s) => s.count > 0).map((s, i) => (
            <div key={i} style={{ width: barW(s.count), background: s.color, borderRadius: "3px" }} />
          ))}
        </div>
        <div style={{ display: "flex", gap: "16px", marginTop: "8px", fontSize: "11px", color: "#475569" }}>
          <span style={{ color: "#34d399" }}>■ local</span>
          <span style={{ color: "#60a5fa" }}>■ federated</span>
          <span style={{ color: "#fbbf24" }}>■ fallback</span>
          <span style={{ color: "#f87171" }}>■ unavailable</span>
        </div>
      </div>

      {/* Per-peer stats */}
      {stats.peers.length > 0 && (
        <>
          <div style={{ fontSize: "12px", color: "#64748b", marginBottom: "8px", marginTop: "4px" }}>Per-peer</div>
          {stats.peers.filter((p) => p.peerId !== "__local__").map((p) => (
            <div key={p.peerId} style={{ ...c.card, padding: "10px 16px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
                <span style={c.mono}>{p.peerId}</span>
                <div style={{ display: "flex", gap: "14px", color: "#64748b" }}>
                  <span>✓ {p.successCount} ✗ {p.failureCount}</span>
                  <span>rate: {(p.successRate * 100).toFixed(0)}%</span>
                  {p.avgLatencyMs !== null && <span>avg {p.avgLatencyMs}ms</span>}
                  <span>{ago(p.lastRoutedAt)}</span>
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </section>
  );
}

// ── Network Model Inventory ───────────────────────────────────────────────────

function ModelInventoryPanel({ inventory }: { inventory: NetworkInventory }) {
  return (
    <section style={c.section}>
      <div style={c.title}>Network Model Inventory</div>
      <div style={c.grid3}>
        <div style={c.stat}>
          <span style={c.statLabel}>Known Peers</span>
          <span style={c.statValue}>{inventory.stats.knownPeers}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Models Tracked</span>
          <span style={c.statValue}>{inventory.stats.totalModelsTracked}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Loaded Network-wide</span>
          <span style={{ ...c.statValue, color: "#34d399" }}>{inventory.stats.loadedAcrossNetwork}</span>
        </div>
      </div>

      {inventory.inventory.length === 0 ? (
        <div style={{ color: "#475569", fontSize: "13px" }}>No peer model inventories received yet.</div>
      ) : (
        inventory.inventory.map((entry) => (
          <div key={entry.inventory.peerId} style={c.card}>
            <div style={{ fontWeight: 600, color: "#c7d2fe", marginBottom: "8px", fontSize: "13px" }}>
              {entry.inventory.peerName}
              <span style={{ ...c.mono, marginLeft: "10px" }}>{entry.inventory.peerId}</span>
            </div>
            {entry.inventory.models.map((m) => (
              <div key={`${m.modelId}-${m.backend}`} style={{ ...c.row }}>
                <span style={{ color: "#94a3b8", fontSize: "12px" }}>{m.modelId} / {m.backend}</span>
                <div style={{ display: "flex", gap: "12px", fontSize: "11px", color: "#475569" }}>
                  <span style={{ color: m.status === "loaded" ? "#34d399" : "#64748b" }}>{m.status}</span>
                  {m.memoryMb !== null && <span>{m.memoryMb} MB</span>}
                  <span>{m.inferenceCount} inferences</span>
                </div>
              </div>
            ))}
          </div>
        ))
      )}
    </section>
  );
}

// ── Context Sync Panel ────────────────────────────────────────────────────────

function ContextSyncPanel({
  history,
  policy,
  onPolicyUpdate,
}: {
  history: ContextSyncHistory;
  policy: ContextSyncPolicy | null;
  onPolicyUpdate: (patch: Partial<ContextSyncPolicy>) => void;
}) {
  return (
    <section style={c.section}>
      <div style={c.title}>Context Synchronisation</div>

      <div style={c.grid4}>
        <div style={c.stat}>
          <span style={c.statLabel}>Exports</span>
          <span style={c.statValue}>{history.stats.totalExports}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Imports</span>
          <span style={c.statValue}>{history.stats.totalImports}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Entries Exported</span>
          <span style={c.statValue}>{history.stats.totalEntriesExported}</span>
        </div>
        <div style={c.stat}>
          <span style={c.statLabel}>Entries Imported</span>
          <span style={c.statValue}>{history.stats.totalEntriesImported}</span>
        </div>
      </div>

      {policy && (
        <div style={c.card}>
          <div style={{ fontSize: "12px", color: "#94a3b8", fontWeight: 600, marginBottom: "10px" }}>Sync Policy</div>
          <div style={{ display: "flex", flexWrap: "wrap" as const, gap: "16px", fontSize: "12px", color: "#64748b" }}>
            <span>Export min trust: <span style={{ color: TRUST_COLORS[policy.minTrustLevelForExport] ?? "#fff" }}>{policy.minTrustLevelForExport}</span></span>
            <span>Import min trust: <span style={{ color: TRUST_COLORS[policy.minTrustLevelForImport] ?? "#fff" }}>{policy.minTrustLevelForImport}</span></span>
            <span>Exportable types: {policy.exportableMemoryTypes.join(", ")}</span>
            <span>Batch size: {policy.maxExportBatchSize}</span>
            <span>Max age: {Math.round(policy.maxEntryAgeMs / 86400000)}d</span>
          </div>
          <div style={{ display: "flex", gap: "8px", marginTop: "12px" }}>
            <button style={c.btn} onClick={() => onPolicyUpdate({ minTrustLevelForExport: "high", minTrustLevelForImport: "high" })}>
              Require High Trust
            </button>
            <button style={{ ...c.btn, background: "#1e293b" }} onClick={() => onPolicyUpdate({ minTrustLevelForExport: "medium", minTrustLevelForImport: "medium" })}>
              Medium Trust
            </button>
          </div>
        </div>
      )}

      {history.history.length > 0 && (
        <>
          <div style={{ fontSize: "12px", color: "#475569", marginTop: "4px", marginBottom: "8px" }}>Recent syncs</div>
          {history.history.slice(0, 10).map((r) => (
            <div key={r.id} style={{ ...c.card, padding: "8px 14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
                <div style={{ display: "flex", gap: "10px" }}>
                  <span style={{ color: r.direction === "export" ? "#60a5fa" : "#34d399" }}>{r.direction}</span>
                  <span style={c.mono}>{r.peerId}</span>
                  <span style={{ color: "#e2e8f0" }}>{r.entryCount} entries</span>
                </div>
                <div style={{ display: "flex", gap: "10px", color: "#475569" }}>
                  <span>trust: {r.trustScore.toFixed(2)}</span>
                  <span>{ago(r.succeededAt)}</span>
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </section>
  );
}

// ── Federation root ───────────────────────────────────────────────────────────

type Tab = "overview" | "peers" | "trust" | "routing" | "models" | "context";

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "peers",    label: "Peers" },
  { id: "trust",    label: "Trust Graph" },
  { id: "routing",  label: "Routing" },
  { id: "models",   label: "Model Inventory" },
  { id: "context",  label: "Context Sync" },
];

export function Federation() {
  const [tab, setTab] = useState<Tab>("overview");
  const [diag, setDiag] = useState<FederationDiagnostics | null>(null);
  const [peers, setPeers] = useState<FederationPeer[]>([]);
  const [edges, setEdges] = useState<TrustEdge[]>([]);
  const [routingStats, setRoutingStats] = useState<RouterStats | null>(null);
  const [inventory, setInventory] = useState<NetworkInventory | null>(null);
  const [syncHistory, setSyncHistory] = useState<ContextSyncHistory | null>(null);
  const [syncPolicy, setSyncPolicy] = useState<ContextSyncPolicy | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [d, p, e, r, inv, sh, sp] = await Promise.all([
        fetchFederationStatus(),
        fetchFederationPeers(),
        fetchTrustEdges(),
        fetchFederationRoutingStats(),
        fetchNetworkModelInventory(),
        fetchContextSyncHistory(),
        fetchContextSyncPolicy(),
      ]);
      setDiag(d);
      setPeers(p.peers);
      setEdges(e.edges);
      setRoutingStats(r);
      setInventory(inv);
      setSyncHistory(sh);
      setSyncPolicy(sp);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const tabStyle = (active: boolean): React.CSSProperties => ({
    background: active ? "#312e81" : "transparent",
    color: active ? "#c7d2fe" : "#94a3b8",
    border: "none", borderRadius: "6px", padding: "5px 12px",
    fontSize: "12px", cursor: "pointer", fontWeight: active ? 600 : 400,
  });

  async function handleToggle() {
    if (!diag) return;
    try {
      if (diag.enabled) await disableFederation();
      else await enableFederation();
      void load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function handleRemovePeer(id: string) {
    try { await removeFederationPeer(id); void load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function handleHealthUpdate(id: string, status: string) {
    try { await updatePeerHealth(id, { status: status as "reachable" | "unreachable" }); void load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function handleSetTrust(peerId: string, level: string, reason: string) {
    try { await setFederationTrust(peerId, level as "none" | "low" | "medium" | "high" | "full", reason); void load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function handleRemoveTrust(peerId: string) {
    try { await removeFederationTrust(peerId); void load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function handlePolicyUpdate(patch: Partial<ContextSyncPolicy>) {
    try { await updateContextSyncPolicy(patch); void load(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
        <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 700, color: "#e2e8f0" }}>
          Federated AI Network
        </h2>
        <button style={{ ...c.btn, padding: "6px 14px" }} onClick={() => void load()} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {err && <div style={{ ...c.err, marginBottom: "12px" }}>Error: {err}</div>}

      <div style={{ display: "flex", gap: "4px", marginBottom: "20px", padding: "6px 8px", background: "#1a1d27", borderRadius: "8px", border: "1px solid #2d3148" }}>
        {TABS.map((t) => (
          <button key={t.id} style={tabStyle(tab === t.id)} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {!diag ? (
        !loading && <div style={{ color: "#475569", fontSize: "13px" }}>No data. Click Refresh.</div>
      ) : (
        <>
          {tab === "overview" && <OverviewPanel diag={diag} onToggle={() => void handleToggle()} />}
          {tab === "peers" && <PeersPanel peers={peers} onRemove={(id) => void handleRemovePeer(id)} onHealthUpdate={(id, s) => void handleHealthUpdate(id, s)} onRefresh={load} />}
          {tab === "trust" && <TrustPanel peers={peers} edges={edges} onSetTrust={(p, l, r) => void handleSetTrust(p, l, r)} onRemoveTrust={(p) => void handleRemoveTrust(p)} />}
          {tab === "routing" && routingStats && <RoutingStatsPanel stats={routingStats} />}
          {tab === "models" && inventory && <ModelInventoryPanel inventory={inventory} />}
          {tab === "context" && syncHistory && <ContextSyncPanel history={syncHistory} policy={syncPolicy} onPolicyUpdate={(p) => void handlePolicyUpdate(p)} />}
        </>
      )}
    </div>
  );
}
