import { render, screen, waitFor, fireEvent, act, cleanup } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { App } from "../App.tsx";
import * as api from "../api.ts";

// ── Mock all API calls ────────────────────────────────────────────────────────

vi.mock("../api.ts", () => ({
  fetchStatus: vi.fn(),
  fetchAgents: vi.fn(),
  fetchEvents: vi.fn(),
  fetchAudit: vi.fn(),
  fetchPolicyDecisions: vi.fn(),
  registerAgent: vi.fn(),
  setAgentState: vi.fn(),
  evaluatePolicy: vi.fn(),
  fetchModels: vi.fn(),
  fetchLoadedModels: vi.fn(),
  loadModel: vi.fn(),
  unloadModel: vi.fn(),
  fetchSessions: vi.fn(),
  fetchActiveSessions: vi.fn(),
  createSession: vi.fn(),
  destroySession: vi.fn(),
  sendPrompt: vi.fn(),
  fetchSkills: vi.fn(),
  fetchTtsStatus: vi.fn(),
  fetchTtsVoices: vi.fn(),
  synthesizeSpeech: vi.fn(),
  fetchTtsCacheStats: vi.fn(),
  clearTtsCache: vi.fn(),
  fetchGpuStatus: vi.fn(),
  fetchSchedulerStats: vi.fn(),
  gpuCompute: vi.fn(),
  fetchMemoryStatus: vi.fn(),
  rememberMemory: vi.fn(),
  recallMemory: vi.fn(),
  loadMemoryContext: vi.fn(),
  listAgentMemories: vi.fn(),
  forgetMemory: vi.fn(),
  fetchObservatorySnapshot: vi.fn(),
  fetchInferenceTimeline: vi.fn(),
  fetchComplianceStatus: vi.fn(),
  evaluateCompliance: vi.fn(),
  fetchComplianceAudit: vi.fn(),
  fetchCompliancePolicies: vi.fn(),
  addCompliancePolicy: vi.fn(),
  removeCompliancePolicy: vi.fn(),
  fetchOversightApprovals: vi.fn(),
  approveOversight: vi.fn(),
  revokeOversight: vi.fn(),
  verifyComplianceChain: vi.fn(),
  fetchFederationStatus: vi.fn(),
  enableFederation: vi.fn(),
  disableFederation: vi.fn(),
  fetchFederationPeers: vi.fn(),
  registerFederationPeer: vi.fn(),
  removeFederationPeer: vi.fn(),
  updatePeerHealth: vi.fn(),
  fetchTrustEdges: vi.fn(),
  setFederationTrust: vi.fn(),
  removeFederationTrust: vi.fn(),
  federationRoute: vi.fn(),
  fetchFederationRoutingStats: vi.fn(),
  fetchNetworkModelInventory: vi.fn(),
  fetchContextSyncPolicy: vi.fn(),
  updateContextSyncPolicy: vi.fn(),
  fetchContextSyncHistory: vi.fn(),
  runPipeline: vi.fn(),
  fetchPipelineRuns: vi.fn(),
  fetchPipelineRun: vi.fn(),
  fetchPipelineStatus: vi.fn(),
}));

// Ensure DOM is reset between every test (guards against stale renders).
afterEach(cleanup);

// ── Default mock data ─────────────────────────────────────────────────────────

const MOCK_STATUS: api.RuntimeStatus = {
  state: "running",
  version: "0.1.0",
  startedAt: Date.now() - 5000,
  uptimeMs: 5000,
  agentCount: 1,
  eventCount: 3,
  subsystems: [
    { name: "local-store", status: "HEALTHY", initialisedAt: Date.now() - 4000 },
    { name: "policy-engine", status: "HEALTHY", initialisedAt: Date.now() - 3000 },
    { name: "agent-kernel", status: "HEALTHY", initialisedAt: Date.now() - 2000 },
  ],
};

const MOCK_AGENT: api.AgentRecord = {
  id: "test_agent",
  name: "Test Agent",
  type: "WORKER",
  state: "REGISTERED",
  capabilities: ["read_status", "write_event"],
  version: "1.0.0",
  entrypoint: "test_agent.ts",
  createdAt: Date.now(),
  lastActiveAt: null,
  errorReason: null,
};

const MOCK_EVENTS: api.RuntimeEvent[] = [
  {
    id: "evt-001",
    type: "runtime.lifecycle.ready",
    timestamp: Date.now(),
    source: "runtime-core",
    priority: "high",
    correlationId: "corr-001",
    payload: { state: "running" },
  },
];

const MOCK_AUDIT_RECORDS: api.AuditRecord[] = [
  {
    id: "aud-001",
    timestamp: Date.now(),
    actor: "runtime-core",
    action: "agent.register",
    resource: "test_agent",
    decision: "ALLOW",
    reason: "Agent registered successfully",
    payloadHash: "abc123def456abc123def456",
    previousHash: "0000000000000000000000000000000000000000000000000000000000000000",
  },
];

const MOCK_DECISION: api.PolicyDecision = {
  id: "dec-001",
  verdict: "ALLOW",
  policyId: "policy-test",
  ruleId: null,
  reason: "Capability read_status is explicitly allowed",
  timestamp: Date.now(),
  evaluatedCapability: "read_status",
  evaluatedResource: "/runtime/status",
  agentId: "test_agent",
  riskLevel: "LOW",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function setupDefaultMocks() {
  vi.mocked(api.fetchStatus).mockResolvedValue(MOCK_STATUS);
  vi.mocked(api.fetchAgents).mockResolvedValue({ agents: [MOCK_AGENT] });
  vi.mocked(api.fetchEvents).mockResolvedValue({ events: MOCK_EVENTS });
  vi.mocked(api.fetchAudit).mockResolvedValue({ records: MOCK_AUDIT_RECORDS, cursor: null });
  vi.mocked(api.fetchPolicyDecisions).mockResolvedValue({ records: [], cursor: null });
  vi.mocked(api.registerAgent).mockResolvedValue(MOCK_AGENT);
  vi.mocked(api.evaluatePolicy).mockResolvedValue(MOCK_DECISION);
  vi.mocked(api.fetchModels).mockResolvedValue({ models: [] });
  vi.mocked(api.fetchLoadedModels).mockResolvedValue({ models: [] });
  vi.mocked(api.loadModel).mockResolvedValue({ ok: true, modelId: "model_1", backend: "local" });
  vi.mocked(api.unloadModel).mockResolvedValue({ ok: true, modelId: "model_1" });
  vi.mocked(api.fetchSessions).mockResolvedValue({ sessions: [], total: 0, active: 0 });
  vi.mocked(api.fetchActiveSessions).mockResolvedValue({ sessions: [] });
  vi.mocked(api.createSession).mockResolvedValue({
    id: "session_1",
    agentId: "test_agent",
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messageCount: 0,
  });
  vi.mocked(api.destroySession).mockResolvedValue({ ok: true });
  vi.mocked(api.sendPrompt).mockResolvedValue({
    sessionId: "session_1",
    response: {
      id: "msg_1",
      model: "mock",
      provider: "mock",
      content: "ok",
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      finishReason: "stop",
      durationMs: 1,
    },
  });
  vi.mocked(api.fetchSkills).mockResolvedValue({ skills: [] });
  vi.mocked(api.fetchTtsStatus).mockResolvedValue({
    state: "ready",
    activeVoiceId: null,
    defaultVoiceId: null,
    cache: { entries: 0, bytes: 0 },
    health: { status: "HEALTHY", checkedAt: Date.now() },
  });
  vi.mocked(api.fetchTtsVoices).mockResolvedValue({ voices: [], voiceState: { defaultVoiceId: null, activeVoiceId: null } });
  vi.mocked(api.synthesizeSpeech).mockResolvedValue({ id: "tts_1", audioPath: "mock.wav", format: "wav", durationMs: 1 });
  vi.mocked(api.fetchTtsCacheStats).mockResolvedValue({ entries: 0, bytes: 0 });
  vi.mocked(api.clearTtsCache).mockResolvedValue({ ok: true });
  vi.mocked(api.fetchGpuStatus).mockResolvedValue({
    backend: "cpu",
    available: false,
    device: null,
    capabilities: { maxBufferSize: 0, shaderF16: false },
    scheduler: { queued: 0, running: 0, completed: 0, failed: 0 },
  });
  vi.mocked(api.fetchSchedulerStats).mockResolvedValue({ queued: 0, running: 0, completed: 0, failed: 0 });
  vi.mocked(api.gpuCompute).mockResolvedValue({ id: "gpu_1", backend: "cpu", durationMs: 1, output: { dtype: "f32", shape: [1], data: [0] } });
  vi.mocked(api.fetchMemoryStatus).mockResolvedValue({
    enabled: true,
    stats: { entries: 0, agentEntries: 0, shortTermEntries: 0, longTermEntries: 0, skillEntries: 0 },
    lastUpdatedAt: Date.now(),
  });
  vi.mocked(api.rememberMemory).mockResolvedValue({ id: "mem_1" });
  vi.mocked(api.recallMemory).mockResolvedValue({ query: "test", results: [], total: 0 });
  vi.mocked(api.loadMemoryContext).mockResolvedValue({ agentId: "test_agent", entries: [], tokenBudget: 0, usedTokens: 0 });
  vi.mocked(api.listAgentMemories).mockResolvedValue({ entries: [], total: 0 });
  vi.mocked(api.forgetMemory).mockResolvedValue({ ok: true });
  vi.mocked(api.fetchObservatorySnapshot).mockResolvedValue({
    models: { rows: [], summary: { total: 0, healthy: 0, degraded: 0, unavailable: 0 } },
    agents: { rows: [], summary: { total: 0, active: 0, idle: 0, failed: 0 } },
    tts: [],
    gpu: [],
    memory: [],
    generatedAt: Date.now(),
  });
  vi.mocked(api.fetchInferenceTimeline).mockResolvedValue({ spans: [], total: 0 });
  vi.mocked(api.fetchComplianceStatus).mockResolvedValue({
    enabled: true,
    classifications: [],
    policyEvaluations: [],
    oversight: [],
    audit: { records: [], total: 0 },
  });
  vi.mocked(api.evaluateCompliance).mockResolvedValue({
    id: "cmp_1",
    modelId: "mock",
    tier: "minimal",
    oversight: "logging_only",
    allowed: true,
    reason: "ok",
    timestamp: Date.now(),
  });
  vi.mocked(api.fetchComplianceAudit).mockResolvedValue({ records: [], total: 0 });
  vi.mocked(api.fetchCompliancePolicies).mockResolvedValue({ rules: [], total: 0 });
  vi.mocked(api.addCompliancePolicy).mockResolvedValue({ id: "rule_1", name: "Mock rule", enabled: true });
  vi.mocked(api.removeCompliancePolicy).mockResolvedValue({ ok: true });
  vi.mocked(api.fetchOversightApprovals).mockResolvedValue({ approvals: [], pendingCount: 0 });
  vi.mocked(api.approveOversight).mockResolvedValue({ ok: true });
  vi.mocked(api.revokeOversight).mockResolvedValue({ ok: true });
  vi.mocked(api.verifyComplianceChain).mockResolvedValue({ valid: true, checkedRecords: 0 });
  vi.mocked(api.fetchFederationStatus).mockResolvedValue({
    enabled: false,
    localPeerId: "local",
    peers: [],
    trustEdges: [],
    router: { totalRoutes: 0, localRoutes: 0, federatedRoutes: 0, failedRoutes: 0 },
    inventory: { models: [], total: 0 },
    sync: { enabled: false, entries: [], history: [] },
  });
  vi.mocked(api.enableFederation).mockResolvedValue({ enabled: true });
  vi.mocked(api.disableFederation).mockResolvedValue({ enabled: false });
  vi.mocked(api.fetchFederationPeers).mockResolvedValue({ peers: [], total: 0, reachable: 0 });
  vi.mocked(api.registerFederationPeer).mockResolvedValue({
    id: "peer_1",
    name: "Peer",
    endpoint: "http://127.0.0.1",
    status: "unknown",
    trustLevel: "low",
    lastSeenAt: null,
  });
  vi.mocked(api.removeFederationPeer).mockResolvedValue({ ok: true });
  vi.mocked(api.updatePeerHealth).mockResolvedValue({ ok: true });
  vi.mocked(api.fetchTrustEdges).mockResolvedValue({ edges: [], total: 0 });
  vi.mocked(api.setFederationTrust).mockResolvedValue({ peerId: "peer_1", trustLevel: "medium" });
  vi.mocked(api.removeFederationTrust).mockResolvedValue({ ok: true });
  vi.mocked(api.federationRoute).mockResolvedValue({ selectedPeerId: "local", strategy: "local_only", reason: "ok" });
  vi.mocked(api.fetchFederationRoutingStats).mockResolvedValue({ totalRoutes: 0, localRoutes: 0, federatedRoutes: 0, failedRoutes: 0 });
  vi.mocked(api.fetchNetworkModelInventory).mockResolvedValue({ models: [], total: 0 });
  vi.mocked(api.fetchContextSyncPolicy).mockResolvedValue({ enabled: false, allowedMemoryTypes: [], maxEntries: 0 });
  vi.mocked(api.updateContextSyncPolicy).mockResolvedValue({ enabled: false, allowedMemoryTypes: [], maxEntries: 0 });
  vi.mocked(api.fetchContextSyncHistory).mockResolvedValue({ entries: [], total: 0 });
  vi.mocked(api.runPipeline).mockResolvedValue({ id: "run_1", status: "completed", steps: [], startedAt: Date.now(), completedAt: Date.now() });
  vi.mocked(api.fetchPipelineRuns).mockResolvedValue({ runs: [], total: 0 });
  vi.mocked(api.fetchPipelineRun).mockResolvedValue({ id: "run_1", status: "completed", steps: [], startedAt: Date.now(), completedAt: Date.now() });
  vi.mocked(api.fetchPipelineStatus).mockResolvedValue({ status: "completed", subsystems: [], recentRuns: [] });
}

beforeEach(() => {
  vi.clearAllMocks();
  setupDefaultMocks();
});

// ── 1. renders dashboard ───────────────────────────────────────────────────────

describe("renders dashboard", () => {
  it("renders the Menog OS brand and all nav tabs", () => {
    render(<App />);
    expect(screen.getByText(/Menog OS/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Overview" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agents" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Events" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Policy" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Audit" })).toBeInTheDocument();
  });

  it("defaults to the Overview tab (aria-current=page)", () => {
    render(<App />);
    const overviewBtn = screen.getByRole("button", { name: "Overview" });
    expect(overviewBtn).toHaveAttribute("aria-current", "page");
  });
});

// ── 2. loads status ────────────────────────────────────────────────────────────

describe("loads status", () => {
  it("calls fetchStatus on mount", () => {
    render(<App />);
    expect(api.fetchStatus).toHaveBeenCalledOnce();
  });

  it("displays runtime state badge after loading", async () => {
    render(<App />);
    await waitFor(() => {
      // The badge shows the state value
      expect(screen.getByText("running")).toBeInTheDocument();
    });
  });

  it("shows version from status response", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("0.1.0")).toBeInTheDocument();
    });
  });

  it("displays subsystem health table with all three subsystems", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("local-store")).toBeInTheDocument();
      expect(screen.getByText("policy-engine")).toBeInTheDocument();
      expect(screen.getByText("agent-kernel")).toBeInTheDocument();
    });
  });

  it("shows HEALTHY status for all subsystems", async () => {
    render(<App />);
    await waitFor(() => {
      const healthyBadges = screen.getAllByText("HEALTHY");
      expect(healthyBadges.length).toBe(3);
    });
  });

  it("shows error message when fetchStatus rejects", async () => {
    vi.mocked(api.fetchStatus).mockRejectedValue(new Error("Connection refused"));
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/connection refused/i)).toBeInTheDocument();
    });
  });
});

// ── 3. displays agents ─────────────────────────────────────────────────────────

describe("displays agents", () => {
  it("navigates to Agents tab and calls fetchAgents", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    expect(api.fetchAgents).toHaveBeenCalledOnce();
  });

  it("shows agent id and name in the table", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    await waitFor(() => {
      expect(screen.getByText("test_agent")).toBeInTheDocument();
      expect(screen.getByText("Test Agent")).toBeInTheDocument();
    });
  });

  it("shows agent type and state badge", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    await waitFor(() => {
      // "WORKER" also appears in the type select default; getAllByText handles multiple matches
      expect(screen.getAllByText("WORKER").length).toBeGreaterThanOrEqual(1);
      // "REGISTERED" is unique — it's a lifecycle state, not a type option
      expect(screen.getByText("REGISTERED")).toBeInTheDocument();
    });
  });

  it("shows capability pills for agent capabilities", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    await waitFor(() => {
      expect(screen.getByText("read_status")).toBeInTheDocument();
      expect(screen.getByText("write_event")).toBeInTheDocument();
    });
  });

  it("shows 'No agents registered yet' when list is empty", async () => {
    vi.mocked(api.fetchAgents).mockResolvedValue({ agents: [] });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    await waitFor(() => {
      expect(screen.getByText(/no agents registered/i)).toBeInTheDocument();
    });
  });
});

// ── 4. submits register agent form ────────────────────────────────────────────

describe("submits register agent form", () => {
  it("renders the Register Agent form on the Agents tab", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    expect(screen.getByLabelText(/agent id/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });

  it("fills and submits the form and calls registerAgent", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));

    fireEvent.change(screen.getByLabelText(/agent id/i), { target: { value: "new_agent" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New Agent" } });

    await act(async () => {
      fireEvent.submit(screen.getByRole("form", { name: /register agent/i }));
    });

    await waitFor(() => {
      expect(api.registerAgent).toHaveBeenCalledOnce();
    });

    const call = vi.mocked(api.registerAgent).mock.calls[0]?.[0];
    expect(call?.id).toBe("new_agent");
    expect(call?.name).toBe("New Agent");
  });

  it("shows error message when registerAgent fails", async () => {
    vi.mocked(api.registerAgent).mockRejectedValue(new Error("Duplicate agent"));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));

    fireEvent.change(screen.getByLabelText(/agent id/i), { target: { value: "dup" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dup" } });

    await act(async () => {
      fireEvent.submit(screen.getByRole("form", { name: /register agent/i }));
    });

    await waitFor(() => {
      expect(screen.getByText(/duplicate agent/i)).toBeInTheDocument();
    });
  });
});

// ── 5. displays policy decision ───────────────────────────────────────────────

describe("displays policy decision", () => {
  it("navigates to Policy tab and shows the evaluator form", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Policy" }));
    expect(screen.getByRole("form", { name: /evaluate policy/i })).toBeInTheDocument();
    expect(screen.getByLabelText("agentId")).toBeInTheDocument();
    expect(screen.getByLabelText("capability")).toBeInTheDocument();
  });

  it("submits policy evaluation form and displays ALLOW verdict", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Policy" }));

    fireEvent.change(screen.getByLabelText("agentId"), { target: { value: "test_agent" } });
    fireEvent.change(screen.getByLabelText("capability"), { target: { value: "read_status" } });

    await act(async () => {
      fireEvent.submit(screen.getByRole("form", { name: /evaluate policy/i }));
    });

    await waitFor(() => {
      expect(api.evaluatePolicy).toHaveBeenCalledOnce();
      expect(screen.getByText("ALLOW")).toBeInTheDocument();
    });
  });

  it("shows the verdict reason from the decision", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Policy" }));

    fireEvent.change(screen.getByLabelText("agentId"), { target: { value: "test_agent" } });
    fireEvent.change(screen.getByLabelText("capability"), { target: { value: "read_status" } });

    await act(async () => {
      fireEvent.submit(screen.getByRole("form", { name: /evaluate policy/i }));
    });

    await waitFor(() => {
      expect(screen.getByText(/capability read_status is explicitly allowed/i)).toBeInTheDocument();
    });
  });

  it("fetches persisted decisions on mount of Policy view", async () => {
    vi.mocked(api.fetchPolicyDecisions).mockResolvedValue({
      records: [MOCK_DECISION],
      cursor: null,
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Policy" }));
    await waitFor(() => {
      expect(api.fetchPolicyDecisions).toHaveBeenCalledOnce();
    });
  });
});
