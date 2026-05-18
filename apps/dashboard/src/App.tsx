import { useState } from "react";
import { Overview } from "./views/Overview.tsx";
import { Agents } from "./views/Agents.tsx";
import { Events } from "./views/Events.tsx";
import { Policy } from "./views/Policy.tsx";
import { Audit } from "./views/Audit.tsx";
import { Models } from "./views/Models.tsx";
import { Sessions } from "./views/Sessions.tsx";
import { Voice } from "./views/Voice.tsx";
import { Compute } from "./views/Compute.tsx";
import { Memory } from "./views/Memory.tsx";
import { Observatory } from "./views/Observatory.tsx";
import { Compliance } from "./views/Compliance.tsx";
import { Federation } from "./views/Federation.tsx";
import { Pipeline } from "./views/Pipeline.tsx";

type View = "overview" | "agents" | "events" | "policy" | "audit" | "models" | "sessions" | "voice" | "compute" | "memory" | "observatory" | "compliance" | "federation" | "pipeline";

const NAV: { id: View; label: string }[] = [
  { id: "overview",    label: "Overview" },
  { id: "pipeline",    label: "Pipeline" },
  { id: "agents",      label: "Agents" },
  { id: "sessions",    label: "Sessions" },
  { id: "models",      label: "Models" },
  { id: "voice",       label: "Voice" },
  { id: "compute",     label: "Compute" },
  { id: "memory",      label: "Memory" },
  { id: "observatory", label: "Observatory" },
  { id: "compliance",  label: "Compliance" },
  { id: "federation",  label: "Federation" },
  { id: "events",      label: "Events" },
  { id: "policy",      label: "Policy" },
  { id: "audit",       label: "Audit" },
];

const css = {
  root: {
    fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
    background: "#0f1117",
    color: "#e2e8f0",
    minHeight: "100vh",
    display: "flex" as const,
    flexDirection: "column" as const,
  },
  header: {
    background: "#1a1d27",
    borderBottom: "1px solid #2d3148",
    padding: "0 24px",
    display: "flex" as const,
    alignItems: "center" as const,
    gap: "32px",
    height: "52px",
  },
  brand: {
    fontWeight: 700,
    fontSize: "15px",
    color: "#818cf8",
    letterSpacing: "0.02em",
  },
  nav: {
    display: "flex" as const,
    gap: "4px",
  },
  navBtn: (active: boolean) => ({
    background: active ? "#312e81" : "transparent",
    color: active ? "#c7d2fe" : "#94a3b8",
    border: "none",
    borderRadius: "6px",
    padding: "6px 14px",
    fontSize: "13px",
    cursor: "pointer" as const,
    fontWeight: active ? 600 : 400,
    transition: "all 0.15s",
  }),
  main: {
    flex: 1,
    padding: "24px",
    maxWidth: "1100px",
    width: "100%",
    margin: "0 auto",
  },
};

export function App() {
  const [view, setView] = useState<View>("overview");

  return (
    <div style={css.root}>
      <header style={css.header}>
        <span style={css.brand}>⬡ Menog OS</span>
        <nav style={css.nav} aria-label="Main navigation">
          {NAV.map((n) => (
            <button
              key={n.id}
              style={css.navBtn(view === n.id)}
              onClick={() => setView(n.id)}
              aria-current={view === n.id ? "page" : undefined}
            >
              {n.label}
            </button>
          ))}
        </nav>
      </header>
      <main style={css.main}>
        {view === "overview" && <Overview />}
        {view === "agents"   && <Agents />}
        {view === "sessions" && <Sessions />}
        {view === "models"   && <Models />}
        {view === "events"   && <Events />}
        {view === "policy"   && <Policy />}
        {view === "audit"    && <Audit />}
        {view === "voice"    && <Voice />}
        {view === "compute"  && <Compute />}
        {view === "memory"      && <Memory />}
        {view === "observatory" && <Observatory />}
        {view === "compliance"  && <Compliance />}
        {view === "federation"  && <Federation />}
        {view === "pipeline"    && <Pipeline />}
      </main>
    </div>
  );
}
