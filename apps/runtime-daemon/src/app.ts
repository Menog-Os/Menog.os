/**
 * How to run:
 *   pnpm --filter runtime-daemon dev
 *
 * Runtime Core is the Phase 1 kernel foundation.
 * This HTTP API is local-only (127.0.0.1). No remote execution, no private file access.
 */

import Fastify from "fastify";
import { z } from "zod";
import type { MenogOSRuntimeApi } from "@menog-os/runtime-core";
import type { AgentRegistryApi } from "@menog-os/agent-kernel";
import { AgentRegistryError as AgentRegistryErrorClass } from "@menog-os/agent-kernel";
import type { PolicyEngineApi } from "@menog-os/policy-engine";
import { PolicyEngineError as PolicyEngineErrorClass } from "@menog-os/policy-engine";
import type { LocalStoreApi, AuditLogApi } from "@menog-os/local-store";
import type { EventBusApi } from "@menog-os/event-bus";
import type { ModelProviderRouterApi, HealthMonitorApi } from "@menog-os/ai-provider";
import type { BonsaiModelRegistryApi } from "@menog-os/bonsai-model-registry";
import type { PiAgentBridgeApi } from "@menog-os/pi-agent-bridge";
import type { LocalTtsRuntimeApi } from "@menog-os/supertonic-adapter";
import type { WebGpuAiRuntimeApi } from "@menog-os/webgpu-ai-runtime";
import type { BonsaiContextMemoryApi } from "@menog-os/bonsai-context-memory";
import type { AiComplianceEngineApi } from "@menog-os/ai-compliance-engine";
import type { FederatedAiNetworkApi } from "@menog-os/federated-ai-network";
import { buildRuntimeSnapshot } from "@menog-os/ai-runtime-dashboard";
import type { DecisionRecord } from "@menog-os/ai-runtime-dashboard";
import { registerPipelineRoutes } from "./pipeline.ts";

// ── Request schemas ───────────────────────────────────────────────────────────

const RegisterAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(["WORKER", "ORCHESTRATOR", "OBSERVER", "GATEWAY"]),
  capabilities: z.array(z.string()),
  version: z.string().min(1),
  entrypoint: z.string().min(1),
});

const SetAgentStateSchema = z.object({
  state: z.enum(["ACTIVE", "PAUSED", "STOPPED", "ERROR"]),
  reason: z.string().optional(),
});

const EvaluatePolicySchema = z.object({
  agentId: z.string().min(1),
  action: z.string().min(1),
  capability: z.string().min(1),
  resource: z.string().min(1),
  context: z.record(z.unknown()).optional(),
  correlationId: z.string().optional(),
});

const AddPolicySchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  allowedCapabilities: z.array(z.string()).default([]),
  deniedCapabilities: z.array(z.string()).default([]),
  requireApprovalCapabilities: z.array(z.string()).default([]),
});

// ── App factory ───────────────────────────────────────────────────────────────

export interface AiRuntimeOptions {
  router: ModelProviderRouterApi;
  healthMonitor: HealthMonitorApi;
  modelRegistry?: BonsaiModelRegistryApi;
  piAgentBridge?: PiAgentBridgeApi;
  ttsRuntime?: LocalTtsRuntimeApi;
  gpuRuntime?: WebGpuAiRuntimeApi;
  contextMemory?: BonsaiContextMemoryApi;
  complianceEngine?: AiComplianceEngineApi;
  federatedNetwork?: FederatedAiNetworkApi;
}

export interface AppOptions {
  runtime: MenogOSRuntimeApi;
  agentRegistry: AgentRegistryApi;
  policyEngine: PolicyEngineApi;
  auditLog: AuditLogApi;
  store: LocalStoreApi;
  bus: EventBusApi;
  port?: number;
  /** Skip the 127.0.0.1 remote-address check — set true in tests. */
  skipLocalhostCheck?: boolean;
  /** Optional Phase 1.2 AI runtime stack. When absent, /ai/* routes return 404. */
  aiRuntime?: AiRuntimeOptions;
}

function isLocalAddress(addr: string): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

const AI_EVENT_PREFIXES = ["ai.", "model.router.", "tts.", "model."];

const CreateSessionSchema = z.object({
  agentId: z.string().min(1),
  preferredProvider: z.string().optional(),
});

const PromptSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(["system", "user", "assistant"]),
    content: z.string(),
  })).min(1),
  taskType: z.enum(["general", "coding", "reasoning", "summarization", "embedding", "tts"]).optional(),
  latencyGoal: z.enum(["realtime", "interactive", "batch"]).optional(),
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
});

const ExecuteSkillSchema = z.object({
  skillId: z.string().min(1),
  params: z.record(z.unknown()).optional(),
});

const RegisterSkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  capability: z.string().min(1),
});

const MEMORY_TYPE = z.enum(["agent", "short_term", "long_term", "skill"]);

const MemoryRememberSchema = z.object({
  agentId: z.string().min(1),
  memoryType: MEMORY_TYPE,
  content: z.string().min(1).max(8000),
  sessionId: z.string().optional(),
  skillId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const MemoryRecallSchema = z.object({
  agentId: z.string().min(1),
  queryText: z.string().min(1).max(2000),
  memoryTypes: z.array(MEMORY_TYPE).optional(),
  sessionId: z.string().optional(),
  topK: z.number().int().min(1).max(100).default(10),
  maxTokens: z.number().int().positive().optional(),
  minScore: z.number().min(0).max(1).default(0),
  correlationId: z.string().optional(),
});

const MemoryContextSchema = z.object({
  agentId: z.string().min(1),
  sessionId: z.string().optional(),
  maxTokens: z.number().int().positive().optional(),
});

const TRUST_LEVEL = z.enum(["none", "low", "medium", "high", "full"]);
const ROUTING_STRATEGY = z.enum(["local_only", "local_first", "best_available", "federated"]);

const RegisterPeerSchema = z.object({
  name:            z.string().min(1),
  address:         z.string().min(1),
  port:            z.number().int().min(1).max(65535),
  runtimeVersion:  z.string().optional(),
  discoveryMethod: z.enum(["manual", "mdns", "broadcast"]).optional(),
  capabilities: z.object({
    modelIds:                z.array(z.string()).optional(),
    backends:                z.array(z.string()).optional(),
    hasContextMemory:        z.boolean().optional(),
    hasComplianceEngine:     z.boolean().optional(),
    maxConcurrentRequests:   z.number().int().positive().optional(),
    supportsContextSync:     z.boolean().optional(),
  }).optional(),
});

const PeerHealthSchema = z.object({
  status:    z.enum(["reachable", "unreachable", "degraded", "unknown"]),
  latencyMs: z.number().int().nonnegative().optional(),
  success:   z.boolean().optional(),
});

const SetTrustSchema = z.object({
  level:  TRUST_LEVEL,
  reason: z.string().optional(),
});

const FedRouteSchema = z.object({
  agentId:         z.string().min(1),
  modelId:         z.string().min(1),
  backend:         z.string().optional(),
  taskType:        z.string().optional(),
  strategy:        ROUTING_STRATEGY.optional(),
  minTrustLevel:   TRUST_LEVEL.optional(),
  correlationId:   z.string().optional(),
});

const ModelInventorySchema = z.object({
  peerId:         z.string().min(1),
  peerName:       z.string().min(1),
  runtimeVersion: z.string().default("unknown"),
  models: z.array(z.object({
    modelId:        z.string().min(1),
    backend:        z.string().min(1),
    status:         z.enum(["loaded", "unloaded", "loading", "failed", "unknown"]),
    memoryMb:       z.number().nullable().default(null),
    inferenceCount: z.number().int().nonnegative().default(0),
    lastInferenceAt: z.number().nullable().default(null),
    contextLimit:   z.number().nullable().default(null),
    quantization:   z.string().nullable().default(null),
  })),
});

const ContextSyncPolicyPatchSchema = z.object({
  minTrustLevelForExport:    TRUST_LEVEL.optional(),
  minTrustLevelForImport:    TRUST_LEVEL.optional(),
  exportableMemoryTypes:     z.array(z.enum(["agent", "short_term", "long_term", "skill"])).optional(),
  importableMemoryTypes:     z.array(z.enum(["agent", "short_term", "long_term", "skill"])).optional(),
  maxExportBatchSize:        z.number().int().positive().optional(),
  maxEntryAgeMs:             z.number().int().positive().optional(),
});

const EU_RISK_TIER = z.enum(["unacceptable", "high", "limited", "minimal"]);

const ComplianceEvaluateSchema = z.object({
  agentId: z.string().min(1),
  agentType: z.string().optional(),
  modelId: z.string().min(1),
  modelSizeLabel: z.string().optional(),
  backend: z.string().optional(),
  taskType: z.string().optional(),
  messages: z.array(z.object({ role: z.string(), content: z.string() })).optional(),
  requestingCapabilities: z.array(z.string()).optional(),
  correlationId: z.string().optional(),
  skillId: z.string().optional(),
});

const ComplianceAddRuleSchema = z.object({
  id: z.string().min(1),
  rule: z.object({
    modelId: z.string().min(1),
    backend: z.string().optional(),
    allowedTaskTypes: z.array(z.string()).default([]),
    deniedTaskTypes: z.array(z.string()).default([]),
    maxRiskTier: EU_RISK_TIER,
    maxTokens: z.number().int().positive().nullable().default(null),
    localOnly: z.boolean().default(true),
    requireOversightForTier: EU_RISK_TIER,
    runtimeRestrictions: z.array(z.string()).default([]),
    allowedAgentTypes: z.array(z.string()).default([]),
  }),
});

const ComplianceApproveSchema = z.object({
  agentId: z.string().min(1),
  modelId: z.string().min(1),
  riskTier: EU_RISK_TIER,
  approvedBy: z.string().min(1),
  reason: z.string().min(1),
  ttlMs: z.number().int().positive().optional(),
});

const TensorInputSchema = z.object({
  shape: z.array(z.number().int().positive()).min(1),
  dtype: z.enum(["f32", "f16", "i32", "u32", "u8"]).default("f32"),
  data: z.array(z.number()),
});

const GpuComputeSchema = z.object({
  agentId: z.string().min(1),
  kernelId: z.string().min(1),
  inputs: z.array(TensorInputSchema).min(1),
  params: z.record(z.number()).optional(),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  allowFallback: z.boolean().default(true),
  correlationId: z.string().optional(),
});

const TtsSynthesizeSchema = z.object({
  agentId: z.string().min(1),
  text: z.string().min(1).max(5000),
  voiceId: z.string().optional(),
  language: z.string().optional(),
  format: z.enum(["wav", "mp3", "ogg", "flac"]).optional(),
  speed: z.number().min(0.25).max(4.0).optional(),
  pitch: z.number().min(0.5).max(2.0).optional(),
  correlationId: z.string().optional(),
  bypassCache: z.boolean().optional(),
});

const LoadModelSchema = z.object({
  modelId: z.enum(["bonsai-8b", "bonsai-4b", "bonsai-1b7"]),
  backend: z.enum(["gguf", "mlx", "webgpu"]),
  requestingAgentId: z.string().optional(),
  correlationId: z.string().optional(),
});

const UnloadModelSchema = z.object({
  correlationId: z.string().optional(),
});

export function buildApp(options: AppOptions) {
  const { runtime, agentRegistry, policyEngine, auditLog, store, bus, port = 7700, skipLocalhostCheck = false, aiRuntime } = options;

  const app = Fastify({ logger: false });

  // ── Security: reject non-localhost connections ────────────────────────────

  if (!skipLocalhostCheck) {
    app.addHook("onRequest", async (_req, reply) => {
      const addr = _req.socket?.remoteAddress ?? "";
      if (!isLocalAddress(addr)) {
        await reply.status(403).send({ error: "Forbidden: local access only" });
      }
    });
  }

  // ── GET /health ───────────────────────────────────────────────────────────

  app.get("/health", async () => {
    const status = runtime.getStatus();
    return { ok: true, state: status.state, version: status.version };
  });

  // ── GET /runtime/status ───────────────────────────────────────────────────

  app.get("/runtime/status", async () => runtime.getStatus());

  // ── GET /agents ───────────────────────────────────────────────────────────

  app.get("/agents", async () => ({
    agents: agentRegistry.listAgents(),
  }));

  // ── GET /events ───────────────────────────────────────────────────────────

  app.get("/events", async () => ({
    events: bus.getRecentEvents(),
  }));

  // ── GET /audit ────────────────────────────────────────────────────────────

  app.get("/audit", async () => auditLog.query({ limit: 100 }));

  // ── GET /policy/decisions ─────────────────────────────────────────────────

  app.get("/policy/decisions", async () =>
    store.query("policy_decisions", { limit: 100 }),
  );

  // ── POST /agents/register ─────────────────────────────────────────────────

  app.post("/agents/register", async (req, reply) => {
    const parsed = RegisterAgentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "Invalid request body",
        details: parsed.error.flatten(),
      });
    }

    try {
      const agent = await runtime.registerAgent(parsed.data);
      return reply.status(201).send(agent);
    } catch (err) {
      if (err instanceof AgentRegistryErrorClass) {
        if (err.code === "DUPLICATE_ID") {
          return reply.status(409).send({ error: "Agent already registered" });
        }
        return reply.status(422).send({ error: err.message });
      }
      return reply.status(500).send({ error: "Internal error" });
    }
  });

  // ── POST /agents/:id/state ────────────────────────────────────────────────

  app.post<{ Params: { id: string } }>("/agents/:id/state", async (req, reply) => {
    const { id } = req.params;
    const parsed = SetAgentStateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "Invalid request body",
        details: parsed.error.flatten(),
      });
    }

    try {
      const agent = await agentRegistry.setAgentState(id, parsed.data.state, parsed.data.reason);
      return reply.send(agent);
    } catch (err) {
      if (err instanceof AgentRegistryErrorClass) {
        if (err.code === "AGENT_NOT_FOUND") {
          return reply.status(404).send({ error: `Agent '${id}' not found` });
        }
        if (err.code === "INVALID_TRANSITION") {
          return reply.status(422).send({ error: err.message });
        }
      }
      return reply.status(500).send({ error: "Internal error" });
    }
  });

  // ── POST /policy ──────────────────────────────────────────────────────────

  app.post("/policy", async (req, reply) => {
    const parsed = AddPolicySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }
    policyEngine.addPolicy(parsed.data);
    return reply.status(201).send({ ok: true, agentId: parsed.data.agentId });
  });

  // ── DELETE /policy/:agentId ───────────────────────────────────────────────

  app.delete<{ Params: { agentId: string } }>("/policy/:agentId", async (req, reply) => {
    policyEngine.removePolicy(req.params.agentId);
    return reply.send({ ok: true });
  });

  // ── POST /policy/evaluate ─────────────────────────────────────────────────

  app.post("/policy/evaluate", async (req, reply) => {
    const parsed = EvaluatePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "Invalid request body",
        details: parsed.error.flatten(),
      });
    }

    try {
      const decision = runtime.evaluatePolicy(parsed.data);
      return reply.send(decision);
    } catch (err) {
      if (err instanceof PolicyEngineErrorClass) {
        if (err.code === "INVALID_REQUEST") {
          return reply.status(400).send({ error: err.message });
        }
      }
      return reply.status(500).send({ error: "Internal error" });
    }
  });

  // ── GET /ai/status ────────────────────────────────────────────────────────

  app.get("/ai/status", async (_req, reply) => {
    if (!aiRuntime) return reply.status(404).send({ error: "AI runtime not configured" });
    const providers = aiRuntime.router.getProviders().map((p) => ({
      name: p.name,
      displayName: p.displayName,
      kind: p.kind,
      priority: p.priority,
      health: p.getHealth(),
    }));
    const statuses = aiRuntime.healthMonitor.getStatuses();
    return { providers, statuses };
  });

  // ── GET /ai/events ────────────────────────────────────────────────────────

  app.get("/ai/events", async (_req, reply) => {
    if (!aiRuntime) return reply.status(404).send({ error: "AI runtime not configured" });
    const all = bus.getRecentEvents();
    const aiEvents = all.filter((e) =>
      AI_EVENT_PREFIXES.some((prefix) => (e as { type: string }).type.startsWith(prefix)),
    );
    return { events: aiEvents };
  });

  // ── GET /bridge/sessions ─────────────────────────────────────────────────

  app.get("/bridge/sessions", async (_req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });
    return {
      sessions: bridge.listSessions(),
      stats: bridge.sessionStats(),
    };
  });

  // ── GET /bridge/sessions/active ───────────────────────────────────────────

  app.get("/bridge/sessions/active", async (_req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });
    return { sessions: bridge.listActiveSessions() };
  });

  // ── POST /bridge/sessions ─────────────────────────────────────────────────

  app.post("/bridge/sessions", async (req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });

    const parsed = CreateSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    try {
      const session = await bridge.createSession(parsed.data.agentId, {
        preferredProvider: parsed.data.preferredProvider,
      });
      return reply.status(201).send(session);
    } catch (err) {
      return reply.status(422).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ── GET /bridge/sessions/:id ──────────────────────────────────────────────

  app.get<{ Params: { id: string } }>("/bridge/sessions/:id", async (req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });

    const session = bridge.getSession(req.params.id);
    if (!session) return reply.status(404).send({ error: `Session ${req.params.id} not found` });
    return session;
  });

  // ── DELETE /bridge/sessions/:id ───────────────────────────────────────────

  app.delete<{ Params: { id: string } }>("/bridge/sessions/:id", async (req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });

    await bridge.destroySession(req.params.id);
    return { ok: true };
  });

  // ── POST /bridge/sessions/:id/prompt ──────────────────────────────────────

  app.post<{ Params: { id: string } }>("/bridge/sessions/:id/prompt", async (req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });

    const parsed = PromptSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    try {
      const result = await bridge.prompt(req.params.id, parsed.data.messages, {
        taskType: parsed.data.taskType,
        latencyGoal: parsed.data.latencyGoal,
        maxTokens: parsed.data.maxTokens,
        temperature: parsed.data.temperature,
      });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("policy") || msg.includes("Policy")) {
        return reply.status(403).send({ error: msg });
      }
      if (msg.includes("not found") || msg.includes("not registered")) {
        return reply.status(404).send({ error: msg });
      }
      return reply.status(500).send({ error: msg });
    }
  });

  // ── POST /bridge/sessions/:id/skill ───────────────────────────────────────

  app.post<{ Params: { id: string } }>("/bridge/sessions/:id/skill", async (req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });

    const parsed = ExecuteSkillSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    try {
      const output = await bridge.executeSkill(req.params.id, parsed.data.skillId, {
        params: parsed.data.params,
      });
      return output;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("policy") || msg.includes("POLICY")) {
        return reply.status(403).send({ error: msg });
      }
      if (msg.includes("not found") || msg.includes("not registered")) {
        return reply.status(404).send({ error: msg });
      }
      return reply.status(500).send({ error: msg });
    }
  });

  // ── GET /bridge/skills ────────────────────────────────────────────────────

  app.get("/bridge/skills", async (_req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });
    return { skills: bridge.listSkills() };
  });

  // ── GET /bridge/hooks ─────────────────────────────────────────────────────

  app.get("/bridge/hooks", async (_req, reply) => {
    const bridge = aiRuntime?.piAgentBridge;
    if (!bridge) return reply.status(404).send({ error: "Pi-Agent bridge not configured" });
    return { hooks: bridge.listHooks().map((h) => ({ id: h.id, event: h.event })) };
  });

  // ── GET /models ───────────────────────────────────────────────────────────

  app.get("/models", async (_req, reply) => {
    const registry = aiRuntime?.modelRegistry;
    if (!registry) return reply.status(404).send({ error: "Model registry not configured" });
    return {
      models: registry.listModels(),
      loadedCount: registry.getLoadedModels().length,
      totalCommittedMemoryMb: registry.totalCommittedMemoryMb(),
    };
  });

  // ── GET /models/loaded ────────────────────────────────────────────────────

  app.get("/models/loaded", async (_req, reply) => {
    const registry = aiRuntime?.modelRegistry;
    if (!registry) return reply.status(404).send({ error: "Model registry not configured" });
    return { models: registry.getLoadedModels() };
  });

  // ── POST /models/load ─────────────────────────────────────────────────────

  app.post("/models/load", async (req, reply) => {
    const registry = aiRuntime?.modelRegistry;
    if (!registry) return reply.status(404).send({ error: "Model registry not configured" });

    const parsed = LoadModelSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const { modelId, backend, requestingAgentId, correlationId } = parsed.data;
    const result = await registry.load(modelId, backend, requestingAgentId, correlationId);

    if (!result.success) {
      return reply.status(422).send({ error: result.reason });
    }
    return reply.status(200).send({ ok: true, modelId, backend });
  });

  // ── POST /models/:modelId/:backend/unload ─────────────────────────────────

  app.post<{ Params: { modelId: string; backend: string } }>(
    "/models/:modelId/:backend/unload",
    async (req, reply) => {
      const registry = aiRuntime?.modelRegistry;
      if (!registry) return reply.status(404).send({ error: "Model registry not configured" });

      const { modelId, backend } = req.params;
      const parsed = UnloadModelSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "Invalid request body" });
      }

      await registry.unload(
        modelId as Parameters<typeof registry.unload>[0],
        backend as Parameters<typeof registry.unload>[1],
        parsed.data.correlationId,
      );
      return { ok: true, modelId, backend };
    },
  );

  // ── GET /models/:modelId/:backend ─────────────────────────────────────────

  app.get<{ Params: { modelId: string; backend: string } }>(
    "/models/:modelId/:backend",
    async (req, reply) => {
      const registry = aiRuntime?.modelRegistry;
      if (!registry) return reply.status(404).send({ error: "Model registry not configured" });

      const entry = registry.getModel(
        req.params.modelId as Parameters<typeof registry.getModel>[0],
        req.params.backend as Parameters<typeof registry.getModel>[1],
      );
      if (!entry) return reply.status(404).send({ error: "Model variant not found" });
      return entry;
    },
  );

  // ── GET /memory/status ────────────────────────────────────────────────────

  app.get("/memory/status", async (_req, reply) => {
    const mem = aiRuntime?.contextMemory;
    if (!mem) return reply.status(404).send({ error: "Context memory not configured" });
    return mem.getDiagnostics();
  });

  // ── POST /memory/remember ─────────────────────────────────────────────────

  app.post("/memory/remember", async (req, reply) => {
    const mem = aiRuntime?.contextMemory;
    if (!mem) return reply.status(404).send({ error: "Context memory not configured" });

    const parsed = MemoryRememberSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    try {
      const id = await mem.remember(parsed.data);
      return reply.status(201).send({ id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("policy") || msg.includes("blocked")) {
        return reply.status(403).send({ error: msg });
      }
      return reply.status(500).send({ error: msg });
    }
  });

  // ── POST /memory/recall ───────────────────────────────────────────────────

  app.post("/memory/recall", async (req, reply) => {
    const mem = aiRuntime?.contextMemory;
    if (!mem) return reply.status(404).send({ error: "Context memory not configured" });

    const parsed = MemoryRecallSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    try {
      const result = await mem.recall(parsed.data);
      return {
        queryId: result.queryId,
        agentId: result.agentId,
        queryTextHash: result.queryTextHash,
        totalCandidates: result.totalCandidates,
        durationMs: result.durationMs,
        searchResults: result.searchResults.map((r) => ({
          id: r.entry.id,
          agentId: r.entry.agentId,
          memoryType: r.entry.memoryType,
          textHash: r.entry.textHash,
          tokenCount: r.entry.tokenCount,
          tags: r.entry.tags,
          score: r.score,
          rank: r.rank,
          createdAt: r.entry.createdAt,
          lastAccessedAt: r.entry.lastAccessedAt,
          accessCount: r.entry.accessCount,
        })),
        contextWindow: {
          totalTokens: result.contextWindow.totalTokens,
          maxTokens: result.contextWindow.maxTokens,
          compressionApplied: result.contextWindow.compressionApplied,
          droppedCount: result.contextWindow.droppedCount,
          entries: result.contextWindow.entries.map((e) => ({
            id: e.id,
            memoryType: e.memoryType,
            text: e.text,
            textHash: e.textHash,
            tokenCount: e.tokenCount,
            tags: e.tags,
            createdAt: e.createdAt,
          })),
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("policy") || msg.includes("blocked")) {
        return reply.status(403).send({ error: msg });
      }
      return reply.status(500).send({ error: msg });
    }
  });

  // ── POST /memory/context ──────────────────────────────────────────────────

  app.post("/memory/context", async (req, reply) => {
    const mem = aiRuntime?.contextMemory;
    if (!mem) return reply.status(404).send({ error: "Context memory not configured" });

    const parsed = MemoryContextSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const { agentId, sessionId, maxTokens } = parsed.data;
    const window = await mem.loadContext(agentId, sessionId, maxTokens);
    return {
      agentId,
      sessionId: sessionId ?? null,
      totalTokens: window.totalTokens,
      maxTokens: window.maxTokens,
      compressionApplied: window.compressionApplied,
      droppedCount: window.droppedCount,
      entries: window.entries.map((e) => ({
        id: e.id,
        memoryType: e.memoryType,
        text: e.text,
        textHash: e.textHash,
        tokenCount: e.tokenCount,
        tags: e.tags,
        createdAt: e.createdAt,
        accessCount: e.accessCount,
      })),
    };
  });

  // ── GET /memory/agents/:agentId ───────────────────────────────────────────

  app.get<{ Params: { agentId: string }; Querystring: { type?: string } }>(
    "/memory/agents/:agentId",
    async (req, reply) => {
      const mem = aiRuntime?.contextMemory;
      if (!mem) return reply.status(404).send({ error: "Context memory not configured" });

      const { agentId } = req.params;
      const memType = req.query.type as Parameters<typeof mem.listMemories>[1] | undefined;
      const entries = mem.listMemories(agentId, memType);

      return {
        agentId,
        count: entries.length,
        entries: entries.map((e) => ({
          id: e.id,
          memoryType: e.memoryType,
          textHash: e.textHash,
          tokenCount: e.tokenCount,
          tags: e.tags,
          sessionId: e.sessionId,
          skillId: e.skillId,
          createdAt: e.createdAt,
          lastAccessedAt: e.lastAccessedAt,
          accessCount: e.accessCount,
        })),
      };
    },
  );

  // ── DELETE /memory/:id ────────────────────────────────────────────────────

  app.delete<{ Params: { id: string } }>("/memory/:id", async (req, reply) => {
    const mem = aiRuntime?.contextMemory;
    if (!mem) return reply.status(404).send({ error: "Context memory not configured" });

    const deleted = await mem.forget(req.params.id);
    if (!deleted) return reply.status(404).send({ error: "Memory entry not found" });
    return { ok: true };
  });

  // ── GET /gpu/status ───────────────────────────────────────────────────────

  app.get("/gpu/status", async (_req, reply) => {
    const gpu = aiRuntime?.gpuRuntime;
    if (!gpu) return reply.status(404).send({ error: "GPU runtime not configured" });
    return gpu.getDiagnostics();
  });

  // ── GET /gpu/scheduler/stats ──────────────────────────────────────────────

  app.get("/gpu/scheduler/stats", async (_req, reply) => {
    const gpu = aiRuntime?.gpuRuntime;
    if (!gpu) return reply.status(404).send({ error: "GPU runtime not configured" });
    return gpu.getSchedulerStats();
  });

  // ── POST /gpu/compute ─────────────────────────────────────────────────────

  app.post("/gpu/compute", async (req, reply) => {
    const gpu = aiRuntime?.gpuRuntime;
    if (!gpu) return reply.status(404).send({ error: "GPU runtime not configured" });

    const parsed = GpuComputeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const { agentId, kernelId, inputs: rawInputs, params, priority, allowFallback, correlationId } = parsed.data;

    try {
      const inputs = rawInputs.map((t) =>
        gpu.tensorFromArray(t.data, t.shape, t.dtype as Parameters<typeof gpu.tensorFromArray>[2]),
      );

      const result = await gpu.executeKernel({
        agentId,
        kernelId,
        inputs,
        params,
        priority,
        allowFallback,
        correlationId,
      });

      return {
        jobId: result.jobId,
        kernelId: result.kernelId,
        backend: result.backend,
        fromFallback: result.fromFallback,
        durationMs: result.durationMs,
        output: {
          shape: result.output.shape,
          dtype: result.output.dtype,
          data: Array.from(result.output.data as Float32Array),
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("policy") || msg.includes("Policy") || msg.includes("blocked")) {
        return reply.status(403).send({ error: msg });
      }
      if (msg.includes("Unsupported") || msg.includes("shape mismatch")) {
        return reply.status(422).send({ error: msg });
      }
      return reply.status(500).send({ error: msg });
    }
  });

  // ── GET /tts/status ───────────────────────────────────────────────────────

  app.get("/tts/status", async (_req, reply) => {
    const tts = aiRuntime?.ttsRuntime;
    if (!tts) return reply.status(404).send({ error: "TTS runtime not configured" });
    return tts.getDiagnostics();
  });

  // ── GET /tts/voices ───────────────────────────────────────────────────────

  app.get("/tts/voices", async (_req, reply) => {
    const tts = aiRuntime?.ttsRuntime;
    if (!tts) return reply.status(404).send({ error: "TTS runtime not configured" });
    return { voices: tts.listVoices(), voiceState: tts.getVoiceState() };
  });

  // ── POST /tts/synthesize ──────────────────────────────────────────────────

  app.post("/tts/synthesize", async (req, reply) => {
    const tts = aiRuntime?.ttsRuntime;
    if (!tts) return reply.status(404).send({ error: "TTS runtime not configured" });

    const parsed = TtsSynthesizeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    try {
      const result = await tts.synthesize(parsed.data);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("policy") || msg.includes("Policy") || msg.includes("blocked")) {
        return reply.status(403).send({ error: msg });
      }
      if (msg.includes("VOICE_NOT_FOUND") || msg.includes("No voice available")) {
        return reply.status(422).send({ error: msg });
      }
      return reply.status(500).send({ error: msg });
    }
  });

  // ── GET /tts/cache/stats ──────────────────────────────────────────────────

  app.get("/tts/cache/stats", async (_req, reply) => {
    const tts = aiRuntime?.ttsRuntime;
    if (!tts) return reply.status(404).send({ error: "TTS runtime not configured" });
    return tts.getCacheStats();
  });

  // ── DELETE /tts/cache ─────────────────────────────────────────────────────

  app.delete("/tts/cache", async (_req, reply) => {
    const tts = aiRuntime?.ttsRuntime;
    if (!tts) return reply.status(404).send({ error: "TTS runtime not configured" });
    tts.clearCache();
    return { ok: true };
  });

  // ── GET /federation/status ───────────────────────────────────────────────

  app.get("/federation/status", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return fed.getDiagnostics();
  });

  // ── POST /federation/enable ───────────────────────────────────────────────

  app.post("/federation/enable", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    fed.setEnabled(true);
    return { ok: true, enabled: true };
  });

  // ── POST /federation/disable ──────────────────────────────────────────────

  app.post("/federation/disable", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    fed.setEnabled(false);
    return { ok: true, enabled: false };
  });

  // ── GET /federation/peers ─────────────────────────────────────────────────

  app.get("/federation/peers", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return { peers: fed.listPeers(), stats: fed.discovery.getStats() };
  });

  // ── POST /federation/peers ────────────────────────────────────────────────

  app.post("/federation/peers", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });

    const parsed = RegisterPeerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const peer = fed.registerPeer(parsed.data);
    return peer;
  });

  // ── DELETE /federation/peers/:id ─────────────────────────────────────────

  app.delete("/federation/peers/:id", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    const ok = fed.removePeer((req.params as { id: string }).id);
    if (!ok) return reply.status(404).send({ error: "Peer not found" });
    return { ok };
  });

  // ── POST /federation/peers/:id/health ─────────────────────────────────────

  app.post("/federation/peers/:id/health", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });

    const parsed = PeerHealthSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const peer = fed.updatePeerHealth((req.params as { id: string }).id, parsed.data);
    if (!peer) return reply.status(404).send({ error: "Peer not found" });
    return peer;
  });

  // ── GET /federation/trust ─────────────────────────────────────────────────

  app.get("/federation/trust", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return { edges: fed.listTrustEdges() };
  });

  // ── POST /federation/trust/:peerId ───────────────────────────────────────

  app.post("/federation/trust/:peerId", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });

    const parsed = SetTrustSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const edge = fed.setTrust(
      (req.params as { peerId: string }).peerId,
      parsed.data.level,
      parsed.data.reason,
    );
    return edge;
  });

  // ── DELETE /federation/trust/:peerId ─────────────────────────────────────

  app.delete("/federation/trust/:peerId", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    const ok = fed.removeTrust((req.params as { peerId: string }).peerId);
    return { ok };
  });

  // ── POST /federation/route ────────────────────────────────────────────────

  app.post("/federation/route", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });

    const parsed = FedRouteSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const decision = fed.route(parsed.data);
    return decision;
  });

  // ── GET /federation/routing/stats ─────────────────────────────────────────

  app.get("/federation/routing/stats", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return fed.router.getStats();
  });

  // ── POST /federation/models/inventory ─────────────────────────────────────

  app.post("/federation/models/inventory", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });

    const parsed = ModelInventorySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    fed.receiveModelInventory(parsed.data);
    return { ok: true };
  });

  // ── GET /federation/models/network ────────────────────────────────────────

  app.get("/federation/models/network", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return {
      inventory: fed.modelSync.getNetworkInventory(),
      stats:     fed.modelSync.getStats(),
    };
  });

  // ── GET /federation/context/policy ────────────────────────────────────────

  app.get("/federation/context/policy", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return fed.contextSync.getPolicy();
  });

  // ── PATCH /federation/context/policy ─────────────────────────────────────

  app.patch("/federation/context/policy", async (req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });

    const parsed = ContextSyncPolicyPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    fed.updateContextSyncPolicy(parsed.data);
    return { ok: true, policy: fed.contextSync.getPolicy() };
  });

  // ── GET /federation/context/history ──────────────────────────────────────

  app.get("/federation/context/history", async (_req, reply) => {
    const fed = aiRuntime?.federatedNetwork;
    if (!fed) return reply.status(404).send({ error: "Federated network not configured" });
    return {
      history: fed.contextSync.getHistory(),
      stats:   fed.contextSync.getStats(),
    };
  });

  // ── GET /compliance/status ────────────────────────────────────────────────

  app.get("/compliance/status", async (_req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });
    return ce.getDiagnostics();
  });

  // ── POST /compliance/evaluate ─────────────────────────────────────────────

  app.post("/compliance/evaluate", async (req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });

    const parsed = ComplianceEvaluateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const decision = await ce.evaluate(parsed.data);
    return decision;
  });

  // ── GET /compliance/audit ─────────────────────────────────────────────────

  app.get("/compliance/audit", async (req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });

    const qs = req.query as Record<string, string>;
    const filter = {
      agentId:   qs["agentId"],
      riskTier:  qs["riskTier"] as "unacceptable" | "high" | "limited" | "minimal" | undefined,
      outcome:   qs["outcome"] as "allowed" | "blocked" | "oversight_required" | undefined,
      limit:     qs["limit"] ? parseInt(qs["limit"]!, 10) : 100,
    };

    return { records: ce.queryAudit(filter), stats: ce.getAuditStats() };
  });

  // ── GET /compliance/policies ──────────────────────────────────────────────

  app.get("/compliance/policies", async (_req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });
    return { rules: ce.listModelPolicyRules() };
  });

  // ── POST /compliance/policies ─────────────────────────────────────────────

  app.post("/compliance/policies", async (req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });

    const parsed = ComplianceAddRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    ce.addModelPolicyRule(parsed.data.id, parsed.data.rule);
    return { ok: true, id: parsed.data.id };
  });

  // ── DELETE /compliance/policies/:id ──────────────────────────────────────

  app.delete("/compliance/policies/:id", async (req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });
    ce.removeModelPolicyRule((req.params as { id: string }).id);
    return { ok: true };
  });

  // ── GET /compliance/oversight ─────────────────────────────────────────────

  app.get("/compliance/oversight", async (_req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });
    return { approvals: ce.listOversightApprovals() };
  });

  // ── POST /compliance/oversight/approve ───────────────────────────────────

  app.post("/compliance/oversight/approve", async (req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });

    const parsed = ComplianceApproveSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const approval = ce.approveOversight(
      parsed.data.agentId,
      parsed.data.modelId,
      parsed.data.riskTier,
      parsed.data.approvedBy,
      parsed.data.reason,
      parsed.data.ttlMs,
    );

    return approval;
  });

  // ── DELETE /compliance/oversight/:approvalId ──────────────────────────────

  app.delete("/compliance/oversight/:approvalId", async (req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });
    const ok = ce.revokeOversight((req.params as { approvalId: string }).approvalId);
    return { ok };
  });

  // ── GET /compliance/chain/verify ──────────────────────────────────────────

  app.get("/compliance/chain/verify", async (_req, reply) => {
    const ce = aiRuntime?.complianceEngine;
    if (!ce) return reply.status(404).send({ error: "Compliance engine not configured" });
    return { valid: ce.verifyAuditChain() };
  });

  // ── GET /observatory/snapshot ─────────────────────────────────────────────

  app.get("/observatory/snapshot", async () => {
    const rawEvents = bus.getRecentEvents() as Array<{
      id: string; type: string; timestamp: number; source: string; correlationId: string; payload: Record<string, unknown>;
    }>;

    const rawDecisions = await auditLog.query({ limit: 500 }).then((r) =>
      (r.records as Array<Record<string, unknown>>)
        .filter((rec) => typeof rec["decision"] === "string" && typeof rec["action"] === "string")
        .map((rec): DecisionRecord => ({
          id: String(rec["id"] ?? ""),
          timestamp: Number(rec["timestamp"] ?? 0),
          agentId: String(rec["actor"] ?? ""),
          capability: String(rec["action"] ?? ""),
          resource: String(rec["resource"] ?? ""),
          verdict: (String(rec["decision"] ?? "DENY")) as DecisionRecord["verdict"],
          reason: String(rec["reason"] ?? ""),
          policyId: null,
          ruleId: null,
          riskLevel: "medium",
        }))
    ).catch(() => [] as DecisionRecord[]);

    const agents = agentRegistry.listAgents() as Array<{
      id: string; name: string; type: string; state: string;
      capabilities: string[]; version: string; createdAt: number; lastActiveAt: number | null;
    }>;

    const sessions = aiRuntime?.piAgentBridge
      ? (aiRuntime.piAgentBridge.listSessions() as Array<{
          id: string; agentId: string; status: string; startedAt: number;
          lastActiveAt: number; promptCount: number; skillCount: number;
        }>)
      : [];

    const modelEntries = aiRuntime?.modelRegistry?.listModels() ?? [];
    const committedMemoryMb = aiRuntime?.modelRegistry?.totalCommittedMemoryMb() ?? 0;

    const ttsSnap = aiRuntime?.ttsRuntime
      ? (() => {
          const d = aiRuntime.ttsRuntime!.getDiagnostics();
          const hitRate = d.cache.hitCount + d.cache.missCount > 0
            ? d.cache.hitCount / (d.cache.hitCount + d.cache.missCount)
            : 0;
          return {
            health: d.health.status,
            synthesisCount: d.synthesisCount,
            failureCount: d.failureCount,
            cacheHitRate: hitRate,
            cacheSize: d.cache.size,
            voiceCount: d.voiceCount,
            totalDurationMs: d.totalDurationMs,
          };
        })()
      : null;

    const gpuSnap = aiRuntime?.gpuRuntime
      ? (() => {
          const d = aiRuntime.gpuRuntime!.getDiagnostics();
          const total = d.kernelCount;
          return {
            backend: d.capabilities?.backend ?? "cpu",
            kernelCount: total,
            fallbackCount: d.fallbackCount,
            fallbackRate: total > 0 ? d.fallbackCount / total : 0,
            totalComputeMs: d.totalComputeMs,
            schedulerQueued: d.scheduler.queued,
            schedulerRunning: d.scheduler.running,
            schedulerCompleted: d.scheduler.completed,
            schedulerFailed: d.scheduler.failed,
          };
        })()
      : null;

    const memSnap = aiRuntime?.contextMemory
      ? (() => {
          const d = aiRuntime.contextMemory!.getDiagnostics();
          return {
            totalEntries: d.stats.totalEntries,
            totalTokens: d.stats.totalTokens,
            agentCount: d.stats.agentCount,
            writeCount: d.writeCount,
            retrievalCount: d.retrievalCount,
            avgRetrievalMs: d.avgRetrievalMs,
            cacheHitRate: d.cacheHitRate,
          };
        })()
      : null;

    return buildRuntimeSnapshot({
      modelEntries,
      committedMemoryMb,
      events: rawEvents,
      decisions: rawDecisions,
      agents,
      sessions,
      tts: ttsSnap,
      gpu: gpuSnap,
      memory: memSnap,
    });
  });

  // ── Pipeline routes ───────────────────────────────────────────────────────

  registerPipelineRoutes(app, {
    bus,
    contextMemory:    aiRuntime?.contextMemory,
    complianceEngine: aiRuntime?.complianceEngine,
    piAgentBridge:    aiRuntime?.piAgentBridge,
    ttsRuntime:       aiRuntime?.ttsRuntime,
    federatedNetwork: aiRuntime?.federatedNetwork,
    modelRegistry:    aiRuntime?.modelRegistry,
  });

  // ── GET /observatory/timeline ─────────────────────────────────────────────

  app.get("/observatory/timeline", async () => {
    const { buildInferenceTimeline } = await import("@menog-os/ai-runtime-dashboard");
    const rawEvents = bus.getRecentEvents() as Array<{
      id: string; type: string; timestamp: number; source: string;
      correlationId: string; payload: Record<string, unknown>;
    }>;
    return buildInferenceTimeline(rawEvents);
  });

  return app;
}

export type AppInstance = ReturnType<typeof buildApp>;
