// Dashboard communicates only through the daemon API.
// No runtime business logic lives here.

const BASE = "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...init?.headers },
    ...init,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ── Shared types ──────────────────────────────────────────────────────────────

export interface AgentRecord {
  id: string;
  name: string;
  type: string;
  state: string;
  capabilities: readonly string[];
  version: string;
  entrypoint: string;
  createdAt: number;
  lastActiveAt: number | null;
  errorReason: string | null;
}

export interface SubsystemHealth {
  name: string;
  status: string;
  error?: string;
  initialisedAt?: number;
}

export interface RuntimeStatus {
  state: string;
  version: string;
  startedAt: number | null;
  uptimeMs: number | null;
  agentCount: number;
  eventCount: number;
  subsystems: SubsystemHealth[];
}

export interface RuntimeEvent {
  id: string;
  type: string;
  timestamp: number;
  source: string;
  priority: string;
  correlationId: string;
  payload: unknown;
}

export interface AuditRecord {
  id: string;
  timestamp: number;
  actor: string;
  action: string;
  resource: string;
  decision: string;
  reason: string;
  payloadHash: string;
  previousHash: string;
}

export interface PolicyDecision {
  id: string;
  verdict: string;
  policyId: string | null;
  ruleId: string | null;
  reason: string;
  timestamp: number;
  evaluatedCapability: string;
  evaluatedResource: string;
  agentId: string;
  riskLevel: string;
}

export interface RegisterAgentInput {
  id: string;
  name: string;
  type: string;
  capabilities: string[];
  version: string;
  entrypoint: string;
}

export interface EvaluatePolicyInput {
  agentId: string;
  action: string;
  capability: string;
  resource: string;
}

// ── API calls ─────────────────────────────────────────────────────────────────

export const fetchStatus = (): Promise<RuntimeStatus> =>
  request<RuntimeStatus>("/runtime/status");

export const fetchAgents = (): Promise<{ agents: AgentRecord[] }> =>
  request("/agents");

export const fetchEvents = (): Promise<{ events: RuntimeEvent[] }> =>
  request("/events");

export const fetchAudit = (): Promise<{ records: AuditRecord[]; cursor: string | null }> =>
  request("/audit");

export const fetchPolicyDecisions = (): Promise<{ records: unknown[]; cursor: string | null }> =>
  request("/policy/decisions");

export const registerAgent = (input: RegisterAgentInput): Promise<AgentRecord> =>
  request("/agents/register", { method: "POST", body: JSON.stringify(input) });

export const setAgentState = (id: string, state: string, reason?: string): Promise<AgentRecord> =>
  request(`/agents/${encodeURIComponent(id)}/state`, {
    method: "POST",
    body: JSON.stringify({ state, reason }),
  });

export const evaluatePolicy = (input: EvaluatePolicyInput): Promise<PolicyDecision> =>
  request("/policy/evaluate", { method: "POST", body: JSON.stringify(input) });

// ── Model registry types ──────────────────────────────────────────────────────

export interface ModelManifest {
  id: string;
  displayName: string;
  sizeLabel: string;
  parameterCount: number;
  backend: string;
  quantization: string;
  memoryRequirementMb: number;
  contextLimit: number;
  inferenceCapabilities: string[];
  policyClassification: string;
  available: boolean;
}

export interface ModelHealthRecord {
  modelId: string;
  backend: string;
  status: string;
  loadedAt: number | null;
  failedAt: number | null;
  failReason: string | null;
  peakMemoryMb: number | null;
  inferenceCount: number;
  lastInferenceAt: number | null;
}

export interface ModelRegistryEntry {
  manifest: ModelManifest;
  health: ModelHealthRecord | null;
  status: string;
}

export interface ModelListResponse {
  models: ModelRegistryEntry[];
  loadedCount: number;
  totalCommittedMemoryMb: number;
}

export interface LoadModelInput {
  modelId: "bonsai-8b" | "bonsai-4b" | "bonsai-1b7";
  backend: "gguf" | "mlx" | "webgpu";
  requestingAgentId?: string;
}

// ── Model API calls ───────────────────────────────────────────────────────────

export const fetchModels = (): Promise<ModelListResponse> =>
  request<ModelListResponse>("/models");

export const fetchLoadedModels = (): Promise<{ models: ModelRegistryEntry[] }> =>
  request("/models/loaded");

export const loadModel = (input: LoadModelInput): Promise<{ ok: boolean; modelId: string; backend: string }> =>
  request("/models/load", { method: "POST", body: JSON.stringify(input) });

export const unloadModel = (
  modelId: string,
  backend: string,
): Promise<{ ok: boolean }> =>
  request(`/models/${encodeURIComponent(modelId)}/${encodeURIComponent(backend)}/unload`, {
    method: "POST",
    body: JSON.stringify({}),
  });

// ── Pi-Agent Bridge types ─────────────────────────────────────────────────────

export type SessionStatus = "active" | "idle" | "completed" | "failed";

export interface AgentBridgeSession {
  id: string;
  agentId: string;
  correlationId: string;
  startedAt: number;
  lastActiveAt: number;
  status: SessionStatus;
  promptCount: number;
  skillCount: number;
  preferredProvider: string | null;
}

export interface SessionStats {
  total: number;
  active: number;
  completed: number;
  failed: number;
}

export interface SessionListResponse {
  sessions: AgentBridgeSession[];
  stats: SessionStats;
}

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface PromptInput {
  messages: PromptMessage[];
  taskType?: "general" | "coding" | "reasoning" | "summarization" | "embedding" | "tts";
  latencyGoal?: "realtime" | "interactive" | "batch";
  maxTokens?: number;
}

export interface PromptResultResponse {
  response: {
    id: string;
    model: string;
    provider: string;
    content: string;
    usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    finishReason: string;
    durationMs: number;
  };
  routingDecision: { selectedProvider: string; score: { total: number } };
  durationMs: number;
}

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  capability: string;
}

// ── Bridge API calls ──────────────────────────────────────────────────────────

export const fetchSessions = (): Promise<SessionListResponse> =>
  request<SessionListResponse>("/bridge/sessions");

export const fetchActiveSessions = (): Promise<{ sessions: AgentBridgeSession[] }> =>
  request("/bridge/sessions/active");

export const createSession = (
  agentId: string,
  preferredProvider?: string,
): Promise<AgentBridgeSession> =>
  request("/bridge/sessions", {
    method: "POST",
    body: JSON.stringify({ agentId, preferredProvider }),
  });

export const destroySession = (sessionId: string): Promise<{ ok: boolean }> =>
  request(`/bridge/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });

export const sendPrompt = (
  sessionId: string,
  input: PromptInput,
): Promise<PromptResultResponse> =>
  request(`/bridge/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: "POST",
    body: JSON.stringify(input),
  });

export const fetchSkills = (): Promise<{ skills: SkillRecord[] }> =>
  request("/bridge/skills");

// ── TTS types ─────────────────────────────────────────────────────────────────

export interface TtsVoice {
  id: string;
  name: string;
  language: string;
  gender: string;
  sampleRate: number;
  description: string;
}

export interface TtsHealthState {
  status: "UNKNOWN" | "HEALTHY" | "UNAVAILABLE" | "DEGRADED";
  latencyMs: number | null;
  version: string | null;
  checkedAt: number | null;
  error: string | null;
}

export interface TtsCacheStats {
  size: number;
  maxSize: number;
  totalBytes: number;
  hitCount: number;
  missCount: number;
  evictionCount: number;
  hitRate: number;
}

export interface TtsDiagnostics {
  health: TtsHealthState;
  voiceCount: number;
  cache: TtsCacheStats;
  synthesisCount: number;
  failureCount: number;
  totalDurationMs: number;
  baseUrl: string;
}

export interface TtsSynthesisResult {
  requestId: string;
  audioBase64: string;
  format: string;
  sampleRate: number;
  durationMs: number;
  voiceId: string;
  fromCache: boolean;
  textHash: string;
}

export interface TtsSynthesizeInput {
  agentId: string;
  text: string;
  voiceId?: string;
  language?: string;
  format?: "wav" | "mp3" | "ogg" | "flac";
  speed?: number;
  pitch?: number;
  bypassCache?: boolean;
}

// ── TTS API calls ─────────────────────────────────────────────────────────────

export const fetchTtsStatus = (): Promise<TtsDiagnostics> =>
  request<TtsDiagnostics>("/tts/status");

export const fetchTtsVoices = (): Promise<{ voices: TtsVoice[]; voiceState: { defaultVoiceId: string | null; activeVoiceId: string | null } }> =>
  request("/tts/voices");

export const synthesizeSpeech = (input: TtsSynthesizeInput): Promise<TtsSynthesisResult> =>
  request("/tts/synthesize", { method: "POST", body: JSON.stringify(input) });

export const fetchTtsCacheStats = (): Promise<TtsCacheStats> =>
  request<TtsCacheStats>("/tts/cache/stats");

export const clearTtsCache = (): Promise<{ ok: boolean }> =>
  request("/tts/cache", { method: "DELETE" });

// ── GPU / WebGPU types ────────────────────────────────────────────────────────

export type GpuBackend = "webgpu" | "cpu";
export type TensorDtype = "f32" | "f16" | "i32" | "u32" | "u8";
export type JobPriority = "low" | "normal" | "high";

export interface GpuCapabilities {
  backend: GpuBackend;
  adapterName: string | null;
  adapterVendor: string | null;
  maxBufferSize: number;
  maxComputeWorkgroupSizeX: number;
  maxComputeWorkgroupsPerDimension: number;
  supportsF16: boolean;
  features: string[];
  detectedAt: number;
}

export interface SchedulerStats {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  totalSubmitted: number;
  averageDurationMs: number;
}

export interface GpuDiagnostics {
  capabilities: GpuCapabilities | null;
  scheduler: SchedulerStats;
  kernelCount: number;
  fallbackCount: number;
  totalComputeMs: number;
  lastComputeAt: number | null;
  supportedKernels: string[];
  bootedAt: number | null;
}

export interface TensorPayload {
  shape: number[];
  dtype: TensorDtype;
  data: number[];
}

export interface GpuComputeInput {
  agentId: string;
  kernelId: string;
  inputs: TensorPayload[];
  params?: Record<string, number>;
  priority?: JobPriority;
  allowFallback?: boolean;
}

export interface GpuComputeResult {
  jobId: string;
  kernelId: string;
  backend: GpuBackend;
  fromFallback: boolean;
  durationMs: number;
  output: TensorPayload;
}

// ── GPU API calls ─────────────────────────────────────────────────────────────

export const fetchGpuStatus = (): Promise<GpuDiagnostics> =>
  request<GpuDiagnostics>("/gpu/status");

export const fetchSchedulerStats = (): Promise<SchedulerStats> =>
  request<SchedulerStats>("/gpu/scheduler/stats");

export const gpuCompute = (input: GpuComputeInput): Promise<GpuComputeResult> =>
  request("/gpu/compute", { method: "POST", body: JSON.stringify(input) });

// ── Context memory types ──────────────────────────────────────────────────────

export type MemoryType = "agent" | "short_term" | "long_term" | "skill";

export interface MemoryStats {
  totalEntries: number;
  totalTokens: number;
  agentCount: number;
  byType: Record<MemoryType, number>;
}

export interface ContextMemoryDiagnostics {
  stats: MemoryStats;
  retrievalCount: number;
  writeCount: number;
  cacheHitRate: number;
  avgRetrievalMs: number;
  vectorDim: number;
  maxTokensPerContext: number;
  bootedAt: number | null;
}

export interface MemoryEntryRecord {
  id: string;
  memoryType: MemoryType;
  textHash: string;
  tokenCount: number;
  tags: string[];
  sessionId: string | null;
  skillId: string | null;
  createdAt: number;
  lastAccessedAt: number;
  accessCount: number;
}

export interface MemoryEntryWithText extends MemoryEntryRecord {
  text: string;
}

export interface SearchResultRecord {
  id: string;
  agentId: string;
  memoryType: MemoryType;
  textHash: string;
  tokenCount: number;
  tags: string[];
  score: number;
  rank: number;
  createdAt: number;
  lastAccessedAt: number;
  accessCount: number;
}

export interface ContextWindowResult {
  totalTokens: number;
  maxTokens: number;
  compressionApplied: boolean;
  droppedCount: number;
  entries: MemoryEntryWithText[];
}

export interface RecallResult {
  queryId: string;
  agentId: string;
  queryTextHash: string;
  totalCandidates: number;
  durationMs: number;
  searchResults: SearchResultRecord[];
  contextWindow: ContextWindowResult;
}

export interface MemoryRememberInput {
  agentId: string;
  memoryType: MemoryType;
  content: string;
  sessionId?: string;
  skillId?: string;
  tags?: string[];
}

export interface MemoryRecallInput {
  agentId: string;
  queryText: string;
  memoryTypes?: MemoryType[];
  topK?: number;
  minScore?: number;
}

// ── Context memory API calls ──────────────────────────────────────────────────

export const fetchMemoryStatus = (): Promise<ContextMemoryDiagnostics> =>
  request<ContextMemoryDiagnostics>("/memory/status");

export const rememberMemory = (input: MemoryRememberInput): Promise<{ id: string }> =>
  request("/memory/remember", { method: "POST", body: JSON.stringify(input) });

export const recallMemory = (input: MemoryRecallInput): Promise<RecallResult> =>
  request("/memory/recall", { method: "POST", body: JSON.stringify(input) });

export const loadMemoryContext = (
  agentId: string,
  sessionId?: string,
): Promise<ContextWindowResult & { agentId: string; sessionId: string | null }> =>
  request("/memory/context", { method: "POST", body: JSON.stringify({ agentId, sessionId }) });

export const listAgentMemories = (
  agentId: string,
  type?: MemoryType,
): Promise<{ agentId: string; count: number; entries: MemoryEntryRecord[] }> =>
  request(`/memory/agents/${encodeURIComponent(agentId)}${type ? `?type=${type}` : ""}`);

export const forgetMemory = (id: string): Promise<{ ok: boolean }> =>
  request(`/memory/${encodeURIComponent(id)}`, { method: "DELETE" });

// ── Observatory types ─────────────────────────────────────────────────────────

export interface ModelHealthRow {
  id: string;
  displayName: string;
  backend: string;
  sizeLabel: string;
  quantization: string;
  memoryRequirementMb: number;
  contextLimit: number;
  policyClassification: string;
  inferenceCapabilities: string[];
  status: string;
  loadedAt: number | null;
  failedAt: number | null;
  failReason: string | null;
  peakMemoryMb: number | null;
  inferenceCount: number;
  lastInferenceAt: number | null;
  available: boolean;
}

export interface ModelHealthSummary {
  totalModels: number;
  loadedCount: number;
  failedCount: number;
  totalCommittedMemoryMb: number;
  avgInferenceCount: number;
  models: ModelHealthRow[];
}

export interface InferenceSpan {
  correlationId: string;
  sessionId: string;
  agentId: string;
  startedAt: number;
  completedAt: number | null;
  durationMs: number | null;
  status: "completed" | "failed" | "in_progress";
  provider: string | null;
  taskType: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  success: boolean | null;
  failReason: string | null;
}

export interface InferenceTimeline {
  totalSpans: number;
  completedSpans: number;
  failedSpans: number;
  inProgressSpans: number;
  avgDurationMs: number;
  p95DurationMs: number;
  spans: InferenceSpan[];
}

export interface DecisionFlowRow {
  capability: string;
  allowCount: number;
  denyCount: number;
  approvalCount: number;
  totalCount: number;
  denyRate: number;
  lastDecisionAt: number;
  recentDecisions: unknown[];
}

export interface DecisionGraph {
  totalDecisions: number;
  allowCount: number;
  denyCount: number;
  approvalCount: number;
  denyRate: number;
  uniqueCapabilities: number;
  uniqueAgents: number;
  byCapability: DecisionFlowRow[];
  recentDenials: unknown[];
}

export interface AgentMonitorEntry {
  id: string;
  name: string;
  type: string;
  state: string;
  capabilities: string[];
  version: string;
  createdAt: number;
  lastActiveAt: number | null;
  activeSessions: number;
  totalSessions: number;
  totalPrompts: number;
  totalSkills: number;
  recentEventTypes: string[];
  isIdle: boolean;
  idleSinceMs: number | null;
}

export interface AgentMonitorSummary {
  totalAgents: number;
  activeAgents: number;
  idleAgents: number;
  stoppedAgents: number;
  totalActiveSessions: number;
  totalPrompts: number;
  agents: AgentMonitorEntry[];
}

export interface TtsSnapshotRow {
  health: string;
  synthesisCount: number;
  failureCount: number;
  cacheHitRate: number;
  cacheSize: number;
  voiceCount: number;
  totalDurationMs: number;
}

export interface GpuSnapshotRow {
  backend: string;
  kernelCount: number;
  fallbackCount: number;
  fallbackRate: number;
  totalComputeMs: number;
  schedulerQueued: number;
  schedulerRunning: number;
  schedulerCompleted: number;
  schedulerFailed: number;
}

export interface MemorySnapshotRow {
  totalEntries: number;
  totalTokens: number;
  agentCount: number;
  writeCount: number;
  retrievalCount: number;
  avgRetrievalMs: number;
  cacheHitRate: number;
}

export interface RuntimeSnapshot {
  snapshotAt: number;
  modelHealth: ModelHealthSummary;
  inferenceTimeline: InferenceTimeline;
  decisionGraph: DecisionGraph;
  agentMonitor: AgentMonitorSummary;
  tts: TtsSnapshotRow | null;
  gpu: GpuSnapshotRow | null;
  memory: MemorySnapshotRow | null;
}

// ── Observatory API calls ─────────────────────────────────────────────────────

export const fetchObservatorySnapshot = (): Promise<RuntimeSnapshot> =>
  request<RuntimeSnapshot>("/observatory/snapshot");

export const fetchInferenceTimeline = (): Promise<InferenceTimeline> =>
  request<InferenceTimeline>("/observatory/timeline");

// ── Compliance types ──────────────────────────────────────────────────────────

export type EuRiskTier = "unacceptable" | "high" | "limited" | "minimal";
export type OversightType = "none" | "logging_only" | "human_review" | "blocked_pending";

export interface ComplianceDiagnostics {
  enabled: boolean;
  totalEvaluations: number;
  allowedCount: number;
  blockedCount: number;
  riskDetectedCount: number;
  auditEntryCount: number;
  chainLength: number;
  oversightPendingCount: number;
}

export interface ComplianceClassification {
  tier: EuRiskTier;
  score: number;
  blocked: boolean;
  blockReason: string | null;
  flags: string[];
  components: {
    modelCapability: number;
    taskType: number;
    promptFlags: number;
    agentType: number;
    composite: number;
  };
}

export interface CompliancePolicyEval {
  allowed: boolean;
  matchedRuleId: string | null;
  reason: string;
  requiresHumanOversight: boolean;
}

export interface ComplianceOversight {
  type: OversightType;
  requiresApproval: boolean;
  approvalId: string | null;
  approvedAt: number | null;
  approvedBy: string | null;
  expiresAt: number | null;
}

export interface ComplianceDecision {
  allowed: boolean;
  blockReason: string | null;
  classification: ComplianceClassification;
  policyEval: CompliancePolicyEval;
  oversight: ComplianceOversight;
  evaluatedAt: number;
}

export interface ComplianceAuditRecord {
  id: string;
  sequenceId: number;
  timestamp: number;
  eventType: string;
  modelId: string;
  agentId: string;
  taskType: string;
  riskTier: EuRiskTier;
  allowed: boolean;
  payloadHash: string;
  chainHash: string;
}

export interface ModelPolicyRule {
  id: string;
  modelId: string;
  maxRiskTier: EuRiskTier;
  allowedTaskTypes: string[] | null;
  deniedTaskTypes: string[];
  allowedAgentTypes: string[] | null;
  runtimeRestrictions: string[];
  requiresHumanOversight: boolean;
  createdAt: number;
}

export interface OversightApproval {
  approvalId: string;
  modelId: string;
  agentId: string;
  taskType: string;
  approvedBy: string;
  approvedAt: number;
  expiresAt: number;
  revoked: boolean;
}

export interface ComplianceEvaluateInput {
  modelId: string;
  agentId: string;
  agentType?: "ORCHESTRATOR" | "GATEWAY" | "WORKER" | "OBSERVER";
  taskType?: "general" | "coding" | "reasoning" | "summarization" | "embedding" | "tts";
  promptText?: string;
  approvalId?: string;
}

export interface AddPolicyRuleInput {
  modelId: string;
  maxRiskTier?: EuRiskTier;
  allowedTaskTypes?: string[];
  deniedTaskTypes?: string[];
  allowedAgentTypes?: string[];
  runtimeRestrictions?: string[];
  requiresHumanOversight?: boolean;
}

export interface ChainVerifyResult {
  valid: boolean;
  chainLength: number;
  firstEntryId: string | null;
  lastEntryId: string | null;
  brokenAtId: string | null;
}

// ── Compliance API calls ──────────────────────────────────────────────────────

export const fetchComplianceStatus = (): Promise<ComplianceDiagnostics> =>
  request<ComplianceDiagnostics>("/compliance/status");

export const evaluateCompliance = (input: ComplianceEvaluateInput): Promise<ComplianceDecision> =>
  request("/compliance/evaluate", { method: "POST", body: JSON.stringify(input) });

export const fetchComplianceAudit = (): Promise<{ records: ComplianceAuditRecord[]; total: number }> =>
  request("/compliance/audit");

export const fetchCompliancePolicies = (): Promise<{ rules: ModelPolicyRule[]; total: number }> =>
  request("/compliance/policies");

export const addCompliancePolicy = (input: AddPolicyRuleInput): Promise<ModelPolicyRule> =>
  request("/compliance/policies", { method: "POST", body: JSON.stringify(input) });

export const removeCompliancePolicy = (id: string): Promise<{ ok: boolean }> =>
  request(`/compliance/policies/${encodeURIComponent(id)}`, { method: "DELETE" });

export const fetchOversightApprovals = (): Promise<{ approvals: OversightApproval[]; pendingCount: number }> =>
  request("/compliance/oversight");

export const approveOversight = (
  modelId: string,
  agentId: string,
  taskType: string,
  approvedBy: string,
  ttlMs?: number,
): Promise<{ approvalId: string; expiresAt: number }> =>
  request("/compliance/oversight/approve", {
    method: "POST",
    body: JSON.stringify({ modelId, agentId, taskType, approvedBy, ttlMs }),
  });

export const revokeOversight = (approvalId: string): Promise<{ ok: boolean }> =>
  request(`/compliance/oversight/${encodeURIComponent(approvalId)}`, { method: "DELETE" });

export const verifyComplianceChain = (): Promise<ChainVerifyResult> =>
  request<ChainVerifyResult>("/compliance/chain/verify");

// ── Federation types ──────────────────────────────────────────────────────────

export type TrustLevel = "none" | "low" | "medium" | "high" | "full";
export type RoutingStrategy = "local_only" | "local_first" | "best_available" | "federated";
export type PeerStatus = "reachable" | "unreachable" | "degraded" | "unknown";

export interface FederationPeer {
  id: string;
  name: string;
  address: string;
  port: number;
  status: PeerStatus;
  discoveryMethod: string;
  capabilities: {
    modelIds: string[];
    backends: string[];
    hasContextMemory: boolean;
    hasComplianceEngine: boolean;
    maxConcurrentRequests: number;
    supportsContextSync: boolean;
  };
  registeredAt: number;
  lastSeenAt: number | null;
  latencyMs: number | null;
}

export interface TrustEdge {
  fromPeerId: string;
  toPeerId: string;
  level: TrustLevel;
  score: number;
  reason: string | null;
  establishedAt: number;
  updatedAt: number;
  revoked: boolean;
}

export interface RouterStats {
  totalRouted: number;
  localCount: number;
  federatedCount: number;
  localFallbackCount: number;
  unavailableCount: number;
  avgLatencyMs: number;
  successRate: number;
  byPeer: Array<{
    peerId: string;
    peerName: string;
    successCount: number;
    failureCount: number;
    avgLatencyMs: number;
    lastRoutedAt: number | null;
  }>;
}

export interface NetworkModelEntry {
  modelId: string;
  displayName: string;
  backend: string;
  sizeLabel: string;
  peerId: string;
  peerName: string;
  publishedAt: number;
  stale: boolean;
}

export interface NetworkInventory {
  localModels: NetworkModelEntry[];
  peerModels: NetworkModelEntry[];
  totalModels: number;
  stalePeerCount: number;
}

export interface ContextSyncPolicy {
  minTrustLevelForExport: TrustLevel;
  minTrustLevelForImport: TrustLevel;
  exportableMemoryTypes: string[];
  maxExportBatchSize: number;
  maxEntryAgeMs: number;
}

export interface ContextSyncEntry {
  peerId: string;
  peerName: string;
  direction: "export" | "import";
  entryCount: number;
  syncedAt: number;
  success: boolean;
  errorReason: string | null;
}

export interface ContextSyncHistory {
  history: ContextSyncEntry[];
  totalExports: number;
  totalImports: number;
  failedCount: number;
}

export interface FederationDiagnostics {
  enabled: boolean;
  localPeerId: string;
  localPeerName: string;
  totalPeers: number;
  reachablePeers: number;
  totalTrustEdges: number;
  routingStats: RouterStats;
  syncPolicy: ContextSyncPolicy;
}

export interface RegisterPeerInput {
  name: string;
  address: string;
  port: number;
  capabilities?: Partial<FederationPeer["capabilities"]>;
}

export interface FedRouteInput {
  modelId?: string;
  taskType?: string;
  strategy?: RoutingStrategy;
  requiredCapabilities?: string[];
  minTrustLevel?: TrustLevel;
}

export interface FedRouteResult {
  outcome: "local" | "federated" | "local_fallback" | "unavailable";
  peerId: string | null;
  peerName: string | null;
  trustScore: number | null;
  compositeScore: number | null;
  federationDisabled: boolean;
  durationMs: number;
}

// ── Federation API calls ──────────────────────────────────────────────────────

export const fetchFederationStatus = (): Promise<FederationDiagnostics> =>
  request<FederationDiagnostics>("/federation/status");

export const enableFederation = (): Promise<{ enabled: boolean }> =>
  request("/federation/enable", { method: "POST", body: JSON.stringify({}) });

export const disableFederation = (): Promise<{ enabled: boolean }> =>
  request("/federation/disable", { method: "POST", body: JSON.stringify({}) });

export const fetchFederationPeers = (): Promise<{ peers: FederationPeer[]; total: number; reachable: number }> =>
  request("/federation/peers");

export const registerFederationPeer = (input: RegisterPeerInput): Promise<FederationPeer> =>
  request("/federation/peers", { method: "POST", body: JSON.stringify(input) });

export const removeFederationPeer = (id: string): Promise<{ ok: boolean }> =>
  request(`/federation/peers/${encodeURIComponent(id)}`, { method: "DELETE" });

export const updatePeerHealth = (
  id: string,
  status: PeerStatus,
  latencyMs?: number,
): Promise<{ ok: boolean }> =>
  request(`/federation/peers/${encodeURIComponent(id)}/health`, {
    method: "POST",
    body: JSON.stringify({ status, latencyMs }),
  });

export const fetchTrustEdges = (): Promise<{ edges: TrustEdge[]; total: number }> =>
  request("/federation/trust");

export const setFederationTrust = (
  peerId: string,
  level: TrustLevel,
  reason?: string,
): Promise<TrustEdge> =>
  request(`/federation/trust/${encodeURIComponent(peerId)}`, {
    method: "POST",
    body: JSON.stringify({ level, reason }),
  });

export const removeFederationTrust = (peerId: string): Promise<{ ok: boolean }> =>
  request(`/federation/trust/${encodeURIComponent(peerId)}`, { method: "DELETE" });

export const federationRoute = (input: FedRouteInput): Promise<FedRouteResult> =>
  request("/federation/route", { method: "POST", body: JSON.stringify(input) });

export const fetchFederationRoutingStats = (): Promise<RouterStats> =>
  request<RouterStats>("/federation/routing/stats");

export const fetchNetworkModelInventory = (): Promise<NetworkInventory> =>
  request<NetworkInventory>("/federation/models/network");

export const fetchContextSyncPolicy = (): Promise<ContextSyncPolicy> =>
  request<ContextSyncPolicy>("/federation/context/policy");

export const updateContextSyncPolicy = (patch: Partial<ContextSyncPolicy>): Promise<ContextSyncPolicy> =>
  request("/federation/context/policy", { method: "PATCH", body: JSON.stringify(patch) });

export const fetchContextSyncHistory = (): Promise<ContextSyncHistory> =>
  request<ContextSyncHistory>("/federation/context/history");

// ── Pipeline types ────────────────────────────────────────────────────────────

export type PipelineStepStatus = "pending" | "running" | "completed" | "failed" | "skipped";
export type PipelineStatus = "completed" | "failed" | "blocked";

export interface PipelineStepRecord {
  name: string;
  label: string;
  status: PipelineStepStatus;
  startedAt: number | null;
  completedAt: number | null;
  durationMs: number | null;
  output: Record<string, unknown> | null;
  error: string | null;
}

export interface PipelineRunResult {
  runId: string;
  agentId: string;
  taskType: string;
  modelId: string | null;
  steps: PipelineStepRecord[];
  inference: {
    content: string;
    model: string;
    provider: string;
    durationMs: number;
    tokenEstimate: number;
  } | null;
  tts: {
    audioBase64: string;
    durationMs: number;
    voiceId: string;
    fromCache: boolean;
  } | null;
  compliance: {
    allowed: boolean;
    tier: string;
    score: number;
    flags: string[];
    oversightType: string;
  } | null;
  memory: {
    injectedCount: number;
    injectedTokens: number;
    savedId: string | null;
  } | null;
  federation: {
    outcome: string;
    peerId: string | null;
    peerName: string | null;
  } | null;
  status: PipelineStatus;
  failedStep: string | null;
  failReason: string | null;
  startedAt: number;
  finishedAt: number;
  totalDurationMs: number;
}

export interface PipelineSubsystemStatus {
  name: string;
  label: string;
  available: boolean;
}

export interface PipelineStatusReport {
  subsystems: PipelineSubsystemStatus[];
  recentRunCount: number;
  successRate: number;
  avgDurationMs: number;
}

export interface PipelineRunInput {
  agentId: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  taskType?: "general" | "coding" | "reasoning" | "summarization" | "embedding";
  enableTts?: boolean;
  ttsVoiceId?: string;
  enableFederationSync?: boolean;
  latencyGoal?: "realtime" | "interactive" | "batch";
  maxTokens?: number;
  preferredModelId?: string;
}

// ── Pipeline API calls ────────────────────────────────────────────────────────

export const runPipeline = (input: PipelineRunInput): Promise<PipelineRunResult> =>
  request("/pipeline/run", { method: "POST", body: JSON.stringify(input) });

export const fetchPipelineRuns = (): Promise<{ runs: PipelineRunResult[]; total: number }> =>
  request("/pipeline/runs");

export const fetchPipelineRun = (runId: string): Promise<PipelineRunResult> =>
  request(`/pipeline/runs/${encodeURIComponent(runId)}`);

export const fetchPipelineStatus = (): Promise<PipelineStatusReport> =>
  request<PipelineStatusReport>("/pipeline/status");
