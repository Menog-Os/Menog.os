import { useState, useEffect } from "react";
import {
  fetchGpuStatus,
  gpuCompute,
} from "../api.ts";
import type { GpuDiagnostics, GpuComputeResult, TensorPayload } from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const css = {
  root: { display: "flex" as const, flexDirection: "column" as const, gap: "20px" },
  heading: { fontSize: "18px", fontWeight: 700, color: "#e2e8f0", margin: 0 },
  card: {
    background: "#1a1d27",
    border: "1px solid #2d3148",
    borderRadius: "10px",
    padding: "16px",
  },
  grid2: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "16px" },
  grid3: { display: "grid" as const, gridTemplateColumns: "repeat(3, 1fr)", gap: "12px" },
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
    color: color,
    border: `1px solid ${color}44`,
  }),
  kv: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "12px" },
  kvKey: { color: "#64748b" },
  kvVal: { color: "#94a3b8", wordBreak: "break-all" as const },
  select: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "13px",
    padding: "6px 10px",
    width: "100%",
  },
  textarea: {
    width: "100%",
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "12px",
    padding: "10px",
    resize: "vertical" as const,
    fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
    boxSizing: "border-box" as const,
    minHeight: "100px",
    lineHeight: "1.5",
  },
  btn: (variant: "primary" | "ghost") => ({
    padding: "7px 16px",
    borderRadius: "6px",
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer" as const,
    border: "none",
    background: variant === "primary" ? "#4f46e5" : "#1e2235",
    color: "#e2e8f0",
  }),
  row: { display: "flex" as const, gap: "10px", alignItems: "center" as const, flexWrap: "wrap" as const },
  code: {
    background: "#0a0c14",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    padding: "12px",
    fontSize: "11px",
    fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
    color: "#a5b4fc",
    overflowX: "auto" as const,
    whiteSpace: "pre-wrap" as const,
    wordBreak: "break-all" as const,
  },
  error: { color: "#f87171", fontSize: "12px", marginTop: "6px" },
  hint: { color: "#64748b", fontSize: "11px" },
  kernelChip: (active: boolean) => ({
    padding: "4px 12px",
    borderRadius: "999px",
    fontSize: "12px",
    fontWeight: 500,
    cursor: "pointer" as const,
    border: "none",
    background: active ? "#312e81" : "#1e2235",
    color: active ? "#c7d2fe" : "#64748b",
    transition: "all 0.15s",
  }),
};

// ── Kernel templates ──────────────────────────────────────────────────────────

interface KernelTemplate {
  kernelId: string;
  description: string;
  example: { inputs: TensorPayload[]; params?: Record<string, number> };
}

const KERNEL_TEMPLATES: KernelTemplate[] = [
  {
    kernelId: "matmul",
    description: "Matrix multiplication A[m,k] × B[k,n] → C[m,n]",
    example: {
      inputs: [
        { shape: [2, 3], dtype: "f32", data: [1, 2, 3, 4, 5, 6] },
        { shape: [3, 2], dtype: "f32", data: [7, 8, 9, 10, 11, 12] },
      ],
    },
  },
  {
    kernelId: "softmax",
    description: "Numerically stable softmax over last dimension",
    example: {
      inputs: [{ shape: [1, 4], dtype: "f32", data: [1, 2, 3, 4] }],
    },
  },
  {
    kernelId: "relu",
    description: "Rectified linear unit: max(0, x)",
    example: {
      inputs: [{ shape: [1, 6], dtype: "f32", data: [-3, -1, 0, 1, 2, 4] }],
    },
  },
  {
    kernelId: "gelu",
    description: "Gaussian error linear unit (tanh approximation)",
    example: {
      inputs: [{ shape: [1, 5], dtype: "f32", data: [-2, -0.5, 0, 0.5, 2] }],
    },
  },
  {
    kernelId: "layernorm",
    description: "Layer normalization over last dimension",
    example: {
      inputs: [{ shape: [2, 4], dtype: "f32", data: [1, 2, 3, 4, 5, 6, 7, 8] }],
      params: { eps: 0.00001 },
    },
  },
  {
    kernelId: "elementwise_add",
    description: "Element-wise addition of two same-shaped tensors",
    example: {
      inputs: [
        { shape: [1, 4], dtype: "f32", data: [1, 2, 3, 4] },
        { shape: [1, 4], dtype: "f32", data: [10, 20, 30, 40] },
      ],
    },
  },
  {
    kernelId: "elementwise_mul",
    description: "Element-wise multiplication of two same-shaped tensors",
    example: {
      inputs: [
        { shape: [1, 4], dtype: "f32", data: [1, 2, 3, 4] },
        { shape: [1, 4], dtype: "f32", data: [2, 2, 2, 2] },
      ],
    },
  },
  {
    kernelId: "transpose",
    description: "Swap last two dimensions of a 2D tensor",
    example: {
      inputs: [{ shape: [2, 3], dtype: "f32", data: [1, 2, 3, 4, 5, 6] }],
    },
  },
];

// ── GPU capabilities card ─────────────────────────────────────────────────────

function CapabilitiesCard({ diag }: { diag: GpuDiagnostics }) {
  const caps = diag.capabilities;
  const isGpu = caps?.backend === "webgpu";

  return (
    <div style={css.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
        <p style={{ ...css.heading, fontSize: "14px" }}>GPU Device</p>
        <span style={css.badge(isGpu ? "#34d399" : "#818cf8")}>
          {caps?.backend?.toUpperCase() ?? "UNKNOWN"}
        </span>
      </div>
      {caps ? (
        <div style={css.kv}>
          <div style={css.kvKey}>Adapter</div>
          <div style={css.kvVal}>{caps.adapterName ?? "CPU"}</div>
          <div style={css.kvKey}>Vendor</div>
          <div style={css.kvVal}>{caps.adapterVendor ?? "—"}</div>
          <div style={css.kvKey}>Max buffer</div>
          <div style={css.kvVal}>{caps.maxBufferSize > 1e9 ? `${(caps.maxBufferSize / 1e9).toFixed(1)} GB` : `${(caps.maxBufferSize / 1e6).toFixed(0)} MB`}</div>
          <div style={css.kvKey}>Workgroup X</div>
          <div style={css.kvVal}>{caps.maxComputeWorkgroupSizeX}</div>
          <div style={css.kvKey}>f16 support</div>
          <div style={css.kvVal}>{caps.supportsF16 ? "Yes" : "No"}</div>
          {caps.features.length > 0 && (
            <>
              <div style={css.kvKey}>Features</div>
              <div style={css.kvVal}>{caps.features.join(", ")}</div>
            </>
          )}
        </div>
      ) : (
        <p style={css.hint}>Awaiting boot…</p>
      )}
    </div>
  );
}

// ── Scheduler stats card ──────────────────────────────────────────────────────

function SchedulerCard({ diag }: { diag: GpuDiagnostics }) {
  const s = diag.scheduler;
  return (
    <div style={css.card}>
      <p style={{ ...css.heading, fontSize: "14px", marginBottom: "14px" }}>Scheduler</p>
      <div style={css.kv}>
        <div style={css.kvKey}>Queued</div>
        <div style={css.kvVal}>{s.queued}</div>
        <div style={css.kvKey}>Running</div>
        <div style={{ ...css.kvVal, color: s.running > 0 ? "#fbbf24" : "#64748b" }}>{s.running}</div>
        <div style={css.kvKey}>Completed</div>
        <div style={css.kvVal}>{s.completed}</div>
        <div style={css.kvKey}>Failed</div>
        <div style={{ ...css.kvVal, color: s.failed > 0 ? "#f87171" : "#64748b" }}>{s.failed}</div>
        <div style={css.kvKey}>Avg duration</div>
        <div style={css.kvVal}>{s.averageDurationMs} ms</div>
        <div style={css.kvKey}>Total submitted</div>
        <div style={css.kvVal}>{s.totalSubmitted}</div>
      </div>
    </div>
  );
}

// ── Kernel executor ───────────────────────────────────────────────────────────

function KernelExecutor({ diag }: { diag: GpuDiagnostics }) {
  const [selectedKernel, setSelectedKernel] = useState<KernelTemplate>(KERNEL_TEMPLATES[0]!);
  const [inputJson, setInputJson] = useState(() => formatTemplate(KERNEL_TEMPLATES[0]!));
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<GpuComputeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function formatTemplate(tpl: KernelTemplate): string {
    return JSON.stringify(tpl.example, null, 2);
  }

  function selectKernel(tpl: KernelTemplate) {
    setSelectedKernel(tpl);
    setInputJson(formatTemplate(tpl));
    setResult(null);
    setError(null);
  }

  async function handleRun() {
    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const parsed = JSON.parse(inputJson) as { inputs: TensorPayload[]; params?: Record<string, number> };
      const res = await gpuCompute({
        agentId: "dashboard",
        kernelId: selectedKernel.kernelId,
        inputs: parsed.inputs,
        params: parsed.params,
        priority: "normal",
        allowFallback: true,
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
      <p style={{ ...css.heading, fontSize: "14px", marginBottom: "14px" }}>Kernel Executor</p>

      {/* Kernel selector chips */}
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "14px" }}>
        {KERNEL_TEMPLATES.map((tpl) => (
          <button
            key={tpl.kernelId}
            style={css.kernelChip(selectedKernel.kernelId === tpl.kernelId)}
            onClick={() => selectKernel(tpl)}
          >
            {tpl.kernelId}
          </button>
        ))}
      </div>

      <p style={{ ...css.hint, marginBottom: "10px" }}>{selectedKernel.description}</p>

      <div style={{ display: "flex", flexDirection: "column" as const, gap: "10px" }}>
        <textarea
          style={css.textarea}
          value={inputJson}
          onChange={(e) => setInputJson(e.target.value)}
          rows={8}
          spellCheck={false}
        />

        <div style={css.row}>
          <button style={css.btn("primary")} onClick={handleRun} disabled={loading}>
            {loading ? "Running…" : "Run kernel"}
          </button>
          <span style={css.hint}>Supported backends: {diag.capabilities?.backend?.toUpperCase() ?? "—"}</span>
        </div>

        {error && <p style={css.error}>{error}</p>}

        {result && (
          <div>
            <div style={{ ...css.row, marginBottom: "8px" }}>
              <span style={css.badge(result.fromFallback ? "#818cf8" : "#34d399")}>
                {result.backend.toUpperCase()}
              </span>
              {result.fromFallback && <span style={css.badge("#64748b")}>CPU fallback</span>}
              <span style={{ ...css.hint }}>{result.durationMs} ms</span>
              <span style={{ ...css.hint }}>job: {result.jobId}</span>
            </div>
            <div style={{ marginBottom: "6px" }}>
              <span style={{ ...css.hint, marginRight: "8px" }}>
                Output shape: [{result.output.shape.join(", ")}]
              </span>
              <span style={css.hint}>dtype: {result.output.dtype}</span>
            </div>
            <div style={css.code}>
              {formatOutputData(result.output.data, result.output.shape)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function formatOutputData(data: number[], shape: number[]): string {
  if (data.length <= 64) {
    // Format as a nested array matching shape
    const formatted = data.map((v) => {
      const s = v.toFixed(6);
      return s.endsWith("000000") ? v.toFixed(2) : v.toFixed(6).replace(/0+$/, "");
    });

    if (shape.length === 2) {
      const [rows, cols] = shape as [number, number];
      const lines: string[] = [];
      for (let r = 0; r < rows; r++) {
        lines.push("  [" + formatted.slice(r * cols, r * cols + cols).join(", ") + "]");
      }
      return `[\n${lines.join(",\n")}\n]`;
    }

    return `[${formatted.join(", ")}]`;
  }

  return `[${data.length} elements, shape [${shape.join(", ")}]]\nFirst 16: [${data.slice(0, 16).map((v) => v.toFixed(4)).join(", ")}…]`;
}

// ── Main view ─────────────────────────────────────────────────────────────────

export function Compute() {
  const [diag, setDiag] = useState<GpuDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const d = await fetchGpuStatus();
      setDiag(d);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 5000);
    return () => clearInterval(id);
  }, []);

  if (error) {
    return (
      <div style={css.root}>
        <p style={css.heading}>Compute</p>
        <p style={{ color: "#f87171", fontSize: "13px" }}>{error}</p>
      </div>
    );
  }

  if (!diag) {
    return (
      <div style={css.root}>
        <p style={css.heading}>Compute</p>
        <p style={{ color: "#64748b", fontSize: "13px" }}>Initialising GPU runtime…</p>
      </div>
    );
  }

  const stats = [
    { label: "Kernels run", value: diag.kernelCount },
    { label: "CPU fallbacks", value: diag.fallbackCount },
    { label: "Total compute", value: diag.totalComputeMs > 0 ? `${diag.totalComputeMs} ms` : "0 ms" },
    { label: "Avg job time", value: diag.scheduler.averageDurationMs > 0 ? `${diag.scheduler.averageDurationMs} ms` : "—" },
  ];

  return (
    <div style={css.root}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <p style={css.heading}>Compute</p>
        <button style={css.btn("ghost")} onClick={() => void load()}>Refresh</button>
      </div>

      <div style={css.statGrid}>
        {stats.map((s) => (
          <div key={s.label} style={css.statCard}>
            <div style={css.statValue}>{s.value}</div>
            <div style={css.statLabel}>{s.label}</div>
          </div>
        ))}
      </div>

      <div style={css.grid2}>
        <CapabilitiesCard diag={diag} />
        <SchedulerCard diag={diag} />
      </div>

      <KernelExecutor diag={diag} />

      <div style={css.card}>
        <p style={{ ...css.heading, fontSize: "14px", marginBottom: "12px" }}>Supported Kernels</p>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" as const }}>
          {diag.supportedKernels.map((k) => (
            <span key={k} style={css.badge("#818cf8")}>{k}</span>
          ))}
        </div>
        <p style={{ ...css.hint, marginTop: "10px" }}>
          All kernels run on CPU (typed-array) until WGSL shaders are registered.
          WebGPU dispatch path is wired and ready for Bonsai model inference.
        </p>
      </div>
    </div>
  );
}
