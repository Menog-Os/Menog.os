import { useState, useEffect, useRef } from "react";
import {
  fetchTtsStatus,
  fetchTtsVoices,
  synthesizeSpeech,
  fetchTtsCacheStats,
  clearTtsCache,
} from "../api.ts";
import type { TtsDiagnostics, TtsVoice, TtsCacheStats } from "../api.ts";

// ── Styles ────────────────────────────────────────────────────────────────────

const css = {
  root: { display: "flex" as const, flexDirection: "column" as const, gap: "20px" },
  heading: { fontSize: "18px", fontWeight: 700, color: "#e2e8f0", margin: 0 },
  subheading: { fontSize: "13px", fontWeight: 600, color: "#94a3b8", margin: 0 },
  grid2: { display: "grid" as const, gridTemplateColumns: "1fr 1fr", gap: "16px" },
  card: {
    background: "#1a1d27",
    border: "1px solid #2d3148",
    borderRadius: "10px",
    padding: "16px",
  },
  statGrid: {
    display: "grid" as const,
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: "12px",
  },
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
  voiceRow: {
    display: "flex" as const,
    alignItems: "center" as const,
    gap: "10px",
    padding: "10px 0",
    borderBottom: "1px solid #2d3148",
  },
  voiceName: { fontWeight: 600, fontSize: "13px", color: "#e2e8f0" },
  voiceMeta: { fontSize: "11px", color: "#64748b" },
  textarea: {
    width: "100%",
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "13px",
    padding: "10px",
    resize: "vertical" as const,
    fontFamily: "inherit",
    boxSizing: "border-box" as const,
    minHeight: "80px",
  },
  select: {
    background: "#0f1117",
    border: "1px solid #2d3148",
    borderRadius: "6px",
    color: "#e2e8f0",
    fontSize: "13px",
    padding: "6px 10px",
  },
  btn: (variant: "primary" | "danger" | "ghost") => ({
    padding: "7px 16px",
    borderRadius: "6px",
    fontSize: "13px",
    fontWeight: 600,
    cursor: "pointer" as const,
    border: "none",
    background: variant === "primary" ? "#4f46e5" : variant === "danger" ? "#7f1d1d" : "#1e2235",
    color: variant === "danger" ? "#fca5a5" : "#e2e8f0",
  }),
  row: { display: "flex" as const, gap: "10px", alignItems: "center" as const, flexWrap: "wrap" as const },
  audioPlayer: {
    width: "100%",
    marginTop: "12px",
    background: "#0f1117",
    borderRadius: "6px",
    border: "1px solid #2d3148",
  },
  error: { color: "#f87171", fontSize: "12px", marginTop: "6px" },
  hint: { color: "#64748b", fontSize: "11px" },
};

function statusColor(s: string): string {
  if (s === "HEALTHY") return "#34d399";
  if (s === "DEGRADED") return "#fbbf24";
  if (s === "UNAVAILABLE") return "#f87171";
  return "#94a3b8";
}

// ── Health card ───────────────────────────────────────────────────────────────

function HealthCard({ diag }: { diag: TtsDiagnostics }) {
  const { health } = diag;
  return (
    <div style={css.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
        <p style={css.heading}>TTS Runtime</p>
        <span style={css.badge(statusColor(health.status))}>{health.status}</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "12px" }}>
        <div style={{ color: "#64748b" }}>Endpoint</div>
        <div style={{ color: "#94a3b8", wordBreak: "break-all" as const }}>{diag.baseUrl}</div>
        <div style={{ color: "#64748b" }}>Version</div>
        <div style={{ color: "#94a3b8" }}>{health.version ?? "—"}</div>
        <div style={{ color: "#64748b" }}>Latency</div>
        <div style={{ color: "#94a3b8" }}>{health.latencyMs != null ? `${health.latencyMs} ms` : "—"}</div>
        <div style={{ color: "#64748b" }}>Voices loaded</div>
        <div style={{ color: "#94a3b8" }}>{diag.voiceCount}</div>
        {health.error && (
          <>
            <div style={{ color: "#64748b" }}>Error</div>
            <div style={{ color: "#f87171" }}>{health.error}</div>
          </>
        )}
      </div>
    </div>
  );
}

// ── Cache card ────────────────────────────────────────────────────────────────

function CacheCard({ stats, onClear }: { stats: TtsCacheStats; onClear: () => void }) {
  return (
    <div style={css.card}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
        <p style={css.heading}>Audio Cache</p>
        <button style={css.btn("danger")} onClick={onClear}>Clear cache</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "12px" }}>
        <div style={{ color: "#64748b" }}>Entries</div>
        <div style={{ color: "#94a3b8" }}>{stats.size} / {stats.maxSize}</div>
        <div style={{ color: "#64748b" }}>Total size</div>
        <div style={{ color: "#94a3b8" }}>{(stats.totalBytes / 1024).toFixed(1)} KB</div>
        <div style={{ color: "#64748b" }}>Hit rate</div>
        <div style={{ color: stats.hitRate >= 50 ? "#34d399" : "#fbbf24" }}>{stats.hitRate}%</div>
        <div style={{ color: "#64748b" }}>Hits / Misses</div>
        <div style={{ color: "#94a3b8" }}>{stats.hitCount} / {stats.missCount}</div>
        <div style={{ color: "#64748b" }}>Evictions</div>
        <div style={{ color: "#94a3b8" }}>{stats.evictionCount}</div>
      </div>
    </div>
  );
}

// ── Voice catalog ─────────────────────────────────────────────────────────────

function VoiceCatalog({
  voices,
  defaultVoiceId,
  selectedVoiceId,
  onSelect,
}: {
  voices: TtsVoice[];
  defaultVoiceId: string | null;
  selectedVoiceId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div style={css.card}>
      <p style={{ ...css.heading, marginBottom: "12px" }}>Voice Catalog</p>
      {voices.length === 0 && <p style={css.hint}>No voices available — is Supertonic running?</p>}
      {voices.map((v) => (
        <div
          key={v.id}
          style={{
            ...css.voiceRow,
            cursor: "pointer",
            background: selectedVoiceId === v.id ? "#1e2235" : "transparent",
            borderRadius: "6px",
            padding: "8px 10px",
          }}
          onClick={() => onSelect(v.id)}
        >
          <div style={{ flex: 1 }}>
            <div style={css.voiceName}>{v.name}</div>
            <div style={css.voiceMeta}>{v.id} · {v.language} · {v.gender} · {v.sampleRate} Hz</div>
            {v.description && <div style={{ ...css.voiceMeta, marginTop: "2px" }}>{v.description}</div>}
          </div>
          <span style={css.badge("#818cf8")}>{v.language}</span>
          {v.id === defaultVoiceId && <span style={css.badge("#34d399")}>default</span>}
          {selectedVoiceId === v.id && <span style={css.badge("#fbbf24")}>selected</span>}
        </div>
      ))}
    </div>
  );
}

// ── Synthesize panel ──────────────────────────────────────────────────────────

function SynthesizePanel({ voices }: { voices: TtsVoice[] }) {
  const [text, setText] = useState("");
  const [voiceId, setVoiceId] = useState("");
  const [format, setFormat] = useState<"wav" | "mp3" | "ogg" | "flac">("wav");
  const [speed, setSpeed] = useState("1.0");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ durationMs: number; voiceId: string; fromCache: boolean; textHash: string } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  async function handleSynthesize() {
    if (!text.trim()) return;
    setLoading(true);
    setError(null);
    setAudioSrc(null);
    setMeta(null);

    try {
      const result = await synthesizeSpeech({
        agentId: "dashboard",
        text: text.trim(),
        voiceId: voiceId || undefined,
        format,
        speed: parseFloat(speed),
        bypassCache: false,
      });

      // Decode base64 to blob for audio playback
      const binary = atob(result.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const mimeTypes: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", flac: "audio/flac" };
      const blob = new Blob([bytes], { type: mimeTypes[result.format] ?? "audio/wav" });
      const url = URL.createObjectURL(blob);

      if (audioSrc) URL.revokeObjectURL(audioSrc);
      setAudioSrc(url);
      setMeta({ durationMs: result.durationMs, voiceId: result.voiceId, fromCache: result.fromCache, textHash: result.textHash });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={css.card}>
      <p style={{ ...css.heading, marginBottom: "14px" }}>Synthesize Speech</p>
      <div style={{ display: "flex", flexDirection: "column" as const, gap: "10px" }}>
        <textarea
          style={css.textarea}
          placeholder="Enter text to synthesize..."
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
        />
        <div style={css.row}>
          <select style={css.select} value={voiceId} onChange={(e) => setVoiceId(e.target.value)}>
            <option value="">— auto voice —</option>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>{v.name} ({v.language})</option>
            ))}
          </select>
          <select style={css.select} value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
            {(["wav", "mp3", "ogg", "flac"] as const).map((f) => (
              <option key={f} value={f}>{f.toUpperCase()}</option>
            ))}
          </select>
          <label style={{ fontSize: "12px", color: "#64748b" }}>
            Speed
            <input
              type="number"
              min={0.25}
              max={4.0}
              step={0.05}
              value={speed}
              onChange={(e) => setSpeed(e.target.value)}
              style={{ ...css.select, width: "64px", marginLeft: "6px" }}
            />
          </label>
          <button style={css.btn("primary")} onClick={handleSynthesize} disabled={loading || !text.trim()}>
            {loading ? "Synthesizing…" : "Synthesize"}
          </button>
        </div>
        {error && <p style={css.error}>{error}</p>}
        {audioSrc && (
          <div>
            <audio
              ref={audioRef}
              src={audioSrc}
              controls
              style={css.audioPlayer}
              autoPlay
            />
            {meta && (
              <div style={{ ...css.row, marginTop: "8px", fontSize: "11px", color: "#64748b" }}>
                <span>voice: {meta.voiceId}</span>
                <span>duration: {meta.durationMs} ms</span>
                <span>hash: {meta.textHash}</span>
                {meta.fromCache && <span style={css.badge("#818cf8")}>from cache</span>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main view ─────────────────────────────────────────────────────────────────

export function Voice() {
  const [diag, setDiag] = useState<TtsDiagnostics | null>(null);
  const [voices, setVoices] = useState<TtsVoice[]>([]);
  const [defaultVoiceId, setDefaultVoiceId] = useState<string | null>(null);
  const [cacheStats, setCacheStats] = useState<TtsCacheStats | null>(null);
  const [selectedVoiceId, setSelectedVoiceId] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const [diagRes, voicesRes, cacheRes] = await Promise.all([
        fetchTtsStatus(),
        fetchTtsVoices(),
        fetchTtsCacheStats(),
      ]);
      setDiag(diagRes);
      setVoices(voicesRes.voices);
      setDefaultVoiceId(voicesRes.voiceState.defaultVoiceId);
      setCacheStats(cacheRes);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 10_000);
    return () => clearInterval(id);
  }, []);

  async function handleClearCache() {
    try {
      await clearTtsCache();
      const stats = await fetchTtsCacheStats();
      setCacheStats(stats);
    } catch {
      // non-fatal
    }
  }

  if (error) {
    return (
      <div style={css.root}>
        <p style={css.heading}>Voice</p>
        <p style={{ color: "#f87171", fontSize: "13px" }}>{error}</p>
      </div>
    );
  }

  if (!diag) {
    return (
      <div style={css.root}>
        <p style={css.heading}>Voice</p>
        <p style={{ color: "#64748b", fontSize: "13px" }}>Loading TTS runtime…</p>
      </div>
    );
  }

  const synthStats = [
    { label: "Syntheses", value: diag.synthesisCount },
    { label: "Failures", value: diag.failureCount },
    { label: "Total audio", value: `${(diag.totalDurationMs / 1000).toFixed(1)}s` },
    { label: "Voices", value: diag.voiceCount },
  ];

  return (
    <div style={css.root}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <p style={css.heading}>Voice</p>
        <button style={css.btn("ghost")} onClick={() => void load()}>Refresh</button>
      </div>

      <div style={css.statGrid}>
        {synthStats.map((s) => (
          <div key={s.label} style={css.statCard}>
            <div style={css.statValue}>{s.value}</div>
            <div style={css.statLabel}>{s.label}</div>
          </div>
        ))}
      </div>

      <div style={css.grid2}>
        <HealthCard diag={diag} />
        {cacheStats && <CacheCard stats={cacheStats} onClear={() => void handleClearCache()} />}
      </div>

      <VoiceCatalog
        voices={voices}
        defaultVoiceId={defaultVoiceId}
        selectedVoiceId={selectedVoiceId}
        onSelect={setSelectedVoiceId}
      />

      <SynthesizePanel voices={voices} />
    </div>
  );
}
