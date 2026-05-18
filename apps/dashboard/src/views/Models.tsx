import { useEffect, useState, useCallback } from "react";
import { fetchModels, loadModel, unloadModel } from "../api.ts";
import type { ModelListResponse, ModelRegistryEntry, LoadModelInput } from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const STATUS_COLOR: Record<string, string> = {
  loaded:    "#4ade80",
  loading:   "#facc15",
  unloading: "#facc15",
  failed:    "#f87171",
  unloaded:  "#64748b",
};

const BACKEND_LABEL: Record<string, string> = {
  gguf:   "GGUF",
  mlx:    "MLX",
  webgpu: "WebGPU",
};

const css = {
  header: { display: "flex" as const, alignItems: "center", justifyContent: "space-between", marginBottom: "20px" },
  title: { fontSize: "15px", fontWeight: 600, color: "#94a3b8" },
  statsRow: { display: "flex" as const, gap: "16px", marginBottom: "24px" },
  stat: { background: "#1a1d27", border: "1px solid #2d3148", borderRadius: "10px", padding: "16px 20px", flex: 1 },
  statLabel: { fontSize: "11px", fontWeight: 600, color: "#64748b", textTransform: "uppercase" as const, letterSpacing: "0.08em", marginBottom: "6px" },
  statValue: { fontSize: "24px", fontWeight: 700, color: "#e2e8f0" },
  grid: { display: "grid" as const, gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: "14px" },
  card: (status: string) => ({
    background: "#1a1d27",
    border: `1px solid ${status === "loaded" ? "#4ade8033" : "#2d3148"}`,
    borderRadius: "10px",
    padding: "18px",
    opacity: 1,
  }),
  cardTop: { display: "flex" as const, justifyContent: "space-between", alignItems: "flex-start", marginBottom: "12px" },
  displayName: { fontSize: "14px", fontWeight: 600, color: "#e2e8f0" },
  statusBadge: (status: string) => ({
    display: "inline-block",
    background: `${STATUS_COLOR[status] ?? "#64748b"}22`,
    color: STATUS_COLOR[status] ?? "#64748b",
    border: `1px solid ${STATUS_COLOR[status] ?? "#64748b"}55`,
    borderRadius: "20px",
    padding: "2px 10px",
    fontSize: "11px",
    fontWeight: 600,
  }),
  meta: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "6px 12px", marginBottom: "14px" },
  metaItem: { fontSize: "12px", color: "#64748b" },
  metaVal: { color: "#94a3b8", fontWeight: 500 },
  capsRow: { display: "flex" as const, flexWrap: "wrap" as const, gap: "5px", marginBottom: "14px" },
  cap: { background: "#312e8133", color: "#818cf8", border: "1px solid #312e8166", borderRadius: "4px", padding: "1px 7px", fontSize: "11px" },
  actions: { display: "flex" as const, gap: "8px" },
  btn: (variant: "primary" | "danger" | "disabled") => ({
    flex: 1,
    padding: "7px 12px",
    borderRadius: "6px",
    border: "none",
    fontSize: "12px",
    fontWeight: 600,
    cursor: variant === "disabled" ? "not-allowed" as const : "pointer" as const,
    background: variant === "primary" ? "#312e81" : variant === "danger" ? "#7f1d1d" : "#1e2235",
    color: variant === "primary" ? "#c7d2fe" : variant === "danger" ? "#fca5a5" : "#475569",
    opacity: variant === "disabled" ? 0.5 : 1,
  }),
  unavailableBanner: { fontSize: "11px", color: "#64748b", fontStyle: "italic" as const, marginBottom: "10px" },
  errorMsg: { color: "#f87171", fontSize: "12px", marginTop: "8px" },
  loading: { color: "#64748b", fontSize: "14px" },
  error: { color: "#f87171", fontSize: "14px", padding: "16px", background: "#2a1a1a", borderRadius: "8px" },
  section: { marginTop: "28px" },
  sectionTitle: { fontSize: "13px", fontWeight: 600, color: "#94a3b8", marginBottom: "12px" },
  policyBadge: (cls: string) => ({
    display: "inline-block",
    background: cls === "unrestricted" ? "#14532d33" : cls === "standard" ? "#1e3a5f33" : "#7f1d1d33",
    color: cls === "unrestricted" ? "#4ade80" : cls === "standard" ? "#60a5fa" : "#f87171",
    border: `1px solid ${cls === "unrestricted" ? "#4ade8044" : cls === "standard" ? "#60a5fa44" : "#f8717144"}`,
    borderRadius: "4px",
    padding: "1px 7px",
    fontSize: "10px",
    fontWeight: 600,
    textTransform: "uppercase" as const,
    letterSpacing: "0.06em",
  }),
};

// ── Component ─────────────────────────────────────────────────────────────────

export function Models() {
  const [data, setData] = useState<ModelListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const refresh = useCallback(() => {
    fetchModels()
      .then(setData)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  function cardKey(entry: ModelRegistryEntry): string {
    return `${entry.manifest.id}::${entry.manifest.backend}`;
  }

  async function handleLoad(entry: ModelRegistryEntry) {
    const k = cardKey(entry);
    setBusy((b) => ({ ...b, [k]: true }));
    setActionError((e) => ({ ...e, [k]: "" }));
    try {
      await loadModel({
        modelId: entry.manifest.id as LoadModelInput["modelId"],
        backend: entry.manifest.backend as LoadModelInput["backend"],
        requestingAgentId: "dashboard",
      });
      refresh();
    } catch (e: unknown) {
      setActionError((prev) => ({ ...prev, [k]: String(e) }));
    } finally {
      setBusy((b) => ({ ...b, [k]: false }));
    }
  }

  async function handleUnload(entry: ModelRegistryEntry) {
    const k = cardKey(entry);
    setBusy((b) => ({ ...b, [k]: true }));
    setActionError((e) => ({ ...e, [k]: "" }));
    try {
      await unloadModel(entry.manifest.id, entry.manifest.backend);
      refresh();
    } catch (e: unknown) {
      setActionError((prev) => ({ ...prev, [k]: String(e) }));
    } finally {
      setBusy((b) => ({ ...b, [k]: false }));
    }
  }

  if (loading) return <p style={css.loading}>Loading model registry…</p>;
  if (error) return <p style={css.error}>Error: {error}</p>;
  if (!data) return <p style={css.loading}>No registry data.</p>;

  const memGb = (data.totalCommittedMemoryMb / 1024).toFixed(1);

  return (
    <div>
      <div style={css.statsRow}>
        <div style={css.stat}>
          <div style={css.statLabel}>Manifest Variants</div>
          <div style={css.statValue}>{data.models.length}</div>
        </div>
        <div style={css.stat}>
          <div style={css.statLabel}>Loaded</div>
          <div style={css.statValue}>{data.loadedCount}</div>
        </div>
        <div style={css.stat}>
          <div style={css.statLabel}>Committed Memory</div>
          <div style={{ ...css.statValue, fontSize: "20px" }}>{memGb} GB</div>
        </div>
      </div>

      <div style={css.grid}>
        {data.models.map((entry) => {
          const k = cardKey(entry);
          const m = entry.manifest;
          const isLoaded = entry.status === "loaded";
          const isLoading = entry.status === "loading" || entry.status === "unloading";
          const isBusy = busy[k] ?? false;

          return (
            <div key={k} style={css.card(entry.status)}>
              <div style={css.cardTop}>
                <div>
                  <div style={css.displayName}>{m.displayName}</div>
                  <div style={{ marginTop: "4px" }}>
                    <span style={css.policyBadge(m.policyClassification)}>{m.policyClassification}</span>
                    {" "}
                    <span style={{ fontSize: "11px", color: "#475569" }}>{BACKEND_LABEL[m.backend] ?? m.backend}</span>
                  </div>
                </div>
                <span style={css.statusBadge(entry.status)}>{entry.status}</span>
              </div>

              {!m.available && (
                <div style={css.unavailableBanner}>WebGPU placeholder — not yet available</div>
              )}

              <div style={css.meta}>
                <div style={css.metaItem}>Memory <span style={css.metaVal}>{(m.memoryRequirementMb / 1024).toFixed(1)} GB</span></div>
                <div style={css.metaItem}>Context <span style={css.metaVal}>{m.contextLimit.toLocaleString()} tok</span></div>
                <div style={css.metaItem}>Quant <span style={css.metaVal}>{m.quantization}</span></div>
                <div style={css.metaItem}>Inferences <span style={css.metaVal}>{entry.health?.inferenceCount ?? 0}</span></div>
              </div>

              <div style={css.capsRow}>
                {m.inferenceCapabilities.map((cap) => (
                  <span key={cap} style={css.cap}>{cap}</span>
                ))}
              </div>

              <div style={css.actions}>
                {!isLoaded ? (
                  <button
                    style={css.btn(!m.available || isBusy || isLoading ? "disabled" : "primary")}
                    disabled={!m.available || isBusy || isLoading}
                    onClick={() => handleLoad(entry)}
                  >
                    {isBusy ? "Loading…" : "Load"}
                  </button>
                ) : (
                  <button
                    style={css.btn(isBusy || isLoading ? "disabled" : "danger")}
                    disabled={isBusy || isLoading}
                    onClick={() => handleUnload(entry)}
                  >
                    {isBusy ? "Unloading…" : "Unload"}
                  </button>
                )}
              </div>

              {actionError[k] && <div style={css.errorMsg}>{actionError[k]}</div>}

              {entry.health?.failReason && entry.status === "failed" && (
                <div style={css.errorMsg}>{entry.health.failReason}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
