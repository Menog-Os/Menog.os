/**
 * Agent Pipeline — Phase 1.2 end-to-end integration orchestrator.
 *
 * Runs a 10-step pipeline that connects every runtime subsystem in sequence:
 * runtime_check → model_resolve → compliance_pre → memory_retrieve →
 * context_inject → inference → tts_synthesize → memory_save →
 * federation_sync → event_emit
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { BonsaiContextMemoryApi } from "@menog-os/bonsai-context-memory";
import type { AiComplianceEngineApi } from "@menog-os/ai-compliance-engine";
import type { PiAgentBridgeApi } from "@menog-os/pi-agent-bridge";
import type { LocalTtsRuntimeApi } from "@menog-os/supertonic-adapter";
import type { FederatedAiNetworkApi } from "@menog-os/federated-ai-network";
import type { BonsaiModelRegistryApi } from "@menog-os/bonsai-model-registry";

// ── Public types ──────────────────────────────────────────────────────────────

export type StepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface PipelineStep {
  name: string;
  label: string;
  status: StepStatus;
  startedAt: number | null;
  completedAt: number | null;
  durationMs: number | null;
  output: Record<string, unknown> | null;
  error: string | null;
}

export interface PipelineRunInput {
  agentId: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  taskType: "general" | "coding" | "reasoning" | "summarization" | "embedding";
  enableTts: boolean;
  ttsVoiceId?: string;
  enableFederationSync: boolean;
  latencyGoal?: "realtime" | "interactive" | "batch";
  maxTokens?: number;
  preferredModelId?: string;
}

export interface PipelineRunResult {
  runId: string;
  agentId: string;
  taskType: string;
  modelId: string | null;
  steps: PipelineStep[];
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
  status: "completed" | "failed" | "blocked";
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

export interface PipelineRouteDeps {
  bus: EventBusApi;
  contextMemory?: BonsaiContextMemoryApi;
  complianceEngine?: AiComplianceEngineApi;
  piAgentBridge?: PiAgentBridgeApi;
  ttsRuntime?: LocalTtsRuntimeApi;
  federatedNetwork?: FederatedAiNetworkApi;
  modelRegistry?: BonsaiModelRegistryApi;
}

// ── ID helper ─────────────────────────────────────────────────────────────────

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// ── Task-type → model preference table ───────────────────────────────────────

const TASK_MODEL_PREFS: Record<string, string[]> = {
  reasoning:     ["bonsai-8b", "bonsai-4b", "bonsai-1b7"],
  coding:        ["bonsai-8b", "bonsai-4b", "bonsai-1b7"],
  general:       ["bonsai-4b", "bonsai-8b", "bonsai-1b7"],
  summarization: ["bonsai-4b", "bonsai-1b7", "bonsai-8b"],
  embedding:     ["bonsai-1b7", "bonsai-4b", "bonsai-8b"],
};

// ── Orchestrator ──────────────────────────────────────────────────────────────

const MAX_RUNS = 50;

interface ComplianceDecisionShape {
  allowed: boolean;
  blockReason: string | null;
  classification: { tier: string; score: number; flags: string[] };
  oversight: { type: string };
}

interface PromptResultShape {
  response: { content: string; model: string; provider: string; durationMs: number };
  durationMs: number;
}

interface TtsResultShape {
  audioBase64: string;
  durationMs: number;
  voiceId: string;
  fromCache: boolean;
}

interface RouteDecisionShape {
  outcome: string;
  peerId: string | null;
  peerName: string | null;
  federationDisabled: boolean;
}

function createOrchestrator(deps: PipelineRouteDeps) {
  const runs: PipelineRunResult[] = [];

  function makeStep(name: string, label: string): PipelineStep {
    return { name, label, status: "pending", startedAt: null, completedAt: null, durationMs: null, output: null, error: null };
  }

  async function exec(step: PipelineStep, fn: () => Promise<Record<string, unknown>>): Promise<boolean> {
    step.status = "running";
    step.startedAt = Date.now();
    try {
      step.output = await fn();
      step.status = "completed";
      step.completedAt = Date.now();
      step.durationMs = step.completedAt - (step.startedAt ?? Date.now());
      return true;
    } catch (err) {
      step.status = "failed";
      step.completedAt = Date.now();
      step.durationMs = step.completedAt - (step.startedAt ?? Date.now());
      step.error = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  function skip(step: PipelineStep, reason: string): void {
    step.status = "skipped";
    step.startedAt = Date.now();
    step.completedAt = Date.now();
    step.durationMs = 0;
    step.output = { skipped: true, reason };
  }

  async function run(input: PipelineRunInput): Promise<PipelineRunResult> {
    const runId = createId("pipe");
    const startedAt = Date.now();
    const { taskType } = input;

    const s1  = makeStep("runtime_check",   "Runtime Check");
    const s2  = makeStep("model_resolve",    "Model Resolution");
    const s3  = makeStep("compliance_pre",   "Pre-Inference Compliance");
    const s4  = makeStep("memory_retrieve",  "Memory Retrieval");
    const s5  = makeStep("context_inject",   "Context Injection");
    const s6  = makeStep("inference",        "Local Inference");
    const s7  = makeStep("tts_synthesize",   "TTS Synthesis");
    const s8  = makeStep("memory_save",      "Memory Persistence");
    const s9  = makeStep("federation_sync",  "Federation Sync");
    const s10 = makeStep("event_emit",       "Event Emission");
    const allSteps = [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10];

    let modelId: string | null = null;
    let sessionId: string | null = null;
    let augMsgs = [...input.messages];
    let inferenceResult: PipelineRunResult["inference"] = null;
    let complianceResult: PipelineRunResult["compliance"] = null;
    let memoryResult: PipelineRunResult["memory"] = null;
    let ttsResult: PipelineRunResult["tts"] = null;
    let fedResult: PipelineRunResult["federation"] = null;
    let pipeStatus: PipelineRunResult["status"] = "completed";
    let failedStep: string | null = null;
    let failReason: string | null = null;
    let halted = false;

    function haltAt(stepName: string, reason: string | null, newStatus: PipelineRunResult["status"], fromIdx: number) {
      halted = true;
      pipeStatus = newStatus;
      failedStep = stepName;
      failReason = reason;
      allSteps.slice(fromIdx).forEach((s) => { if (s.status === "pending") skip(s, `upstream_${newStatus}`); });
    }

    // ── Step 1: Runtime check ─────────────────────────────────────────────────

    await exec(s1, async () => {
      const available: string[] = [];
      if (deps.modelRegistry)    available.push("model_registry");
      if (deps.contextMemory)    available.push("context_memory");
      if (deps.complianceEngine) available.push("compliance_engine");
      if (deps.piAgentBridge)    available.push("inference_bridge");
      if (deps.ttsRuntime)       available.push("tts_runtime");
      if (deps.federatedNetwork) available.push("federated_network");
      return { agentId: input.agentId, subsystemsOnline: available.length, subsystems: available };
    });

    // ── Step 2: Model resolution ──────────────────────────────────────────────

    if (!halted) {
      await exec(s2, async () => {
        if (input.preferredModelId) {
          modelId = input.preferredModelId;
          return { modelId, source: "preferred" };
        }
        if (deps.modelRegistry) {
          const loaded = deps.modelRegistry.getLoadedModels() as Array<{ manifest: { id: string } }>;
          const prefs = TASK_MODEL_PREFS[taskType] ?? ["bonsai-4b", "bonsai-8b", "bonsai-1b7"];
          for (const pref of prefs) {
            const found = loaded.find((m) => m.manifest.id === pref);
            if (found) {
              modelId = found.manifest.id;
              return { modelId, source: "task_preference" };
            }
          }
          if (loaded.length > 0) {
            modelId = (loaded[0] as { manifest: { id: string } }).manifest.id;
            return { modelId, source: "first_loaded_fallback" };
          }
        }
        modelId = "bonsai-4b";
        return { modelId, source: "default_fallback", note: "no_models_loaded" };
      });
    }

    // ── Step 3: Pre-inference compliance ──────────────────────────────────────

    if (!halted) {
      if (deps.complianceEngine && modelId) {
        const ok = await exec(s3, async () => {
          const decision = await (deps.complianceEngine!.evaluate({
            agentId: input.agentId,
            modelId: modelId!,
            taskType,
            messages: input.messages,
          }) as Promise<ComplianceDecisionShape>);
          complianceResult = {
            allowed:       decision.allowed,
            tier:          decision.classification.tier,
            score:         decision.classification.score,
            flags:         decision.classification.flags,
            oversightType: decision.oversight.type,
          };
          if (!decision.allowed) {
            throw new Error(decision.blockReason ?? "blocked by compliance engine");
          }
          return complianceResult as Record<string, unknown>;
        });
        if (!ok) haltAt("compliance_pre", s3.error, "blocked", 3);
      } else {
        skip(s3, deps.complianceEngine ? "no_model_resolved" : "compliance_not_configured");
      }
    }

    // ── Step 4: Memory retrieval ──────────────────────────────────────────────

    if (!halted) {
      if (deps.contextMemory) {
        await exec(s4, async () => {
          const userMsg = input.messages.find((m) => m.role === "user")?.content ?? "";
          const result = await deps.contextMemory!.recall({
            agentId:     input.agentId,
            queryText:   userMsg.slice(0, 500),
            topK:        5,
            memoryTypes: ["long_term", "skill"],
            minScore:    0.2,
          } as Parameters<BonsaiContextMemoryApi["recall"]>[0]);

          const entries = (result as unknown as {
            contextWindow: { totalTokens: number; entries: Array<{ text: string; memoryType: string; tags: string[] }> };
            totalCandidates: number;
            durationMs: number;
          }).contextWindow;

          memoryResult = {
            injectedCount:  entries.entries.length,
            injectedTokens: entries.totalTokens,
            savedId:        null,
          };

          return {
            injectedCount:   entries.entries.length,
            injectedTokens:  entries.totalTokens,
            totalCandidates: (result as unknown as { totalCandidates: number }).totalCandidates,
            durationMs:      (result as unknown as { durationMs: number }).durationMs,
            preview: entries.entries.slice(0, 3).map((e) => ({ type: e.memoryType, text: e.text.slice(0, 80) })),
          };
        });
      } else {
        skip(s4, "memory_not_configured");
        memoryResult = { injectedCount: 0, injectedTokens: 0, savedId: null };
      }
    }

    // ── Step 5: Context injection ─────────────────────────────────────────────

    if (!halted) {
      await exec(s5, async () => {
        const entries = s4.status === "completed" && s4.output
          ? ((s4.output as { preview?: Array<{ type: string; text: string }> }).preview ?? [])
          : [];

        if (entries.length > 0) {
          const block = `[Memory Context]\n${entries.map((e, i) => `${i + 1}. [${e.type}] ${e.text}`).join("\n")}`;
          const sysMsg = augMsgs.find((m) => m.role === "system");
          if (sysMsg) {
            sysMsg.content = `${sysMsg.content}\n\n${block}`;
          } else {
            augMsgs = [{ role: "system", content: block }, ...augMsgs];
          }
        }

        return {
          originalMessageCount: input.messages.length,
          augmentedMessageCount: augMsgs.length,
          injectedMemoryEntries: entries.length,
          hasSystemContext: augMsgs.some((m) => m.role === "system"),
        };
      });
    }

    // ── Step 6: Local inference ───────────────────────────────────────────────

    if (!halted) {
      if (deps.piAgentBridge) {
        const ok = await exec(s6, async () => {
          const session = await deps.piAgentBridge!.createSession(input.agentId, {});
          sessionId = (session as unknown as { id: string }).id;

          const result = await (deps.piAgentBridge!.prompt(
            sessionId,
            augMsgs,
            {
              taskType:    input.taskType,
              latencyGoal: input.latencyGoal,
              maxTokens:   input.maxTokens,
            },
          ) as Promise<PromptResultShape>);

          inferenceResult = {
            content:        result.response.content,
            model:          result.response.model,
            provider:       result.response.provider,
            durationMs:     result.response.durationMs,
            tokenEstimate:  Math.ceil(result.response.content.length / 4),
          };

          return {
            model:     result.response.model,
            provider:  result.response.provider,
            durationMs: result.response.durationMs,
            preview:   result.response.content.slice(0, 200) + (result.response.content.length > 200 ? "…" : ""),
          };
        });
        if (!ok) haltAt("inference", s6.error, "failed", 6);
      } else {
        skip(s6, "inference_bridge_not_configured");
      }
    }

    // ── Step 7: TTS synthesis (optional) ─────────────────────────────────────

    if (!halted && inferenceResult) {
      if (input.enableTts && deps.ttsRuntime) {
        await exec(s7, async () => {
          const result = await (deps.ttsRuntime!.synthesize({
            agentId: input.agentId,
            text:    inferenceResult!.content.slice(0, 1000),
            voiceId: input.ttsVoiceId,
            format:  "wav",
          } as Parameters<LocalTtsRuntimeApi["synthesize"]>[0]) as Promise<TtsResultShape>);

          ttsResult = {
            audioBase64: result.audioBase64,
            durationMs:  result.durationMs,
            voiceId:     result.voiceId,
            fromCache:   result.fromCache,
          };

          return { voiceId: result.voiceId, durationMs: result.durationMs, fromCache: result.fromCache, bytes: result.audioBase64.length };
        });
      } else {
        skip(s7, input.enableTts ? "tts_not_configured" : "tts_disabled");
      }
    } else if (!halted) {
      skip(s7, "no_inference_output");
    }

    // ── Step 8: Memory persistence ────────────────────────────────────────────

    if (!halted && inferenceResult) {
      if (deps.contextMemory) {
        await exec(s8, async () => {
          const id = await deps.contextMemory!.remember({
            agentId:    input.agentId,
            memoryType: "long_term",
            content:    `[${taskType}] ${inferenceResult!.content.slice(0, 2000)}`,
            sessionId:  sessionId ?? undefined,
            tags:       ["pipeline_run", taskType],
          } as Parameters<BonsaiContextMemoryApi["remember"]>[0]) as unknown as string;

          if (memoryResult) memoryResult.savedId = id;
          return { savedId: id, memoryType: "long_term", tags: ["pipeline_run", taskType] };
        });
      } else {
        skip(s8, "memory_not_configured");
      }
    } else if (!halted) {
      skip(s8, "no_inference_output");
    }

    // ── Step 9: Federation sync ───────────────────────────────────────────────

    if (!halted) {
      if (input.enableFederationSync && deps.federatedNetwork) {
        if ((deps.federatedNetwork as unknown as { isEnabled(): boolean }).isEnabled?.() !== false) {
          await exec(s9, async () => {
            const routeDecision = (deps.federatedNetwork!.route as unknown as (p: unknown) => RouteDecisionShape)({
              agentId:   input.agentId,
              modelId:   modelId ?? "bonsai-4b",
              taskType,
              strategy:  "local_first",
            });
            fedResult = {
              outcome:  routeDecision.outcome,
              peerId:   routeDecision.peerId,
              peerName: routeDecision.peerName,
            };
            return fedResult as Record<string, unknown>;
          });
        } else {
          skip(s9, "federation_disabled");
        }
      } else {
        skip(s9, input.enableFederationSync ? "federation_not_configured" : "federation_sync_skipped");
      }
    }

    // ── Step 10: Event emission ───────────────────────────────────────────────

    await exec(s10, async () => {
      const eventId = createId("evt");
      deps.bus.publish(createRuntimeEvent({
        type:          "pipeline.run.completed",
        source:        "agent-pipeline",
        correlationId: runId,
        priority:      "normal",
        payload: {
          runId,
          agentId:     input.agentId,
          taskType,
          modelId,
          status:      pipeStatus,
          stepCount:   allSteps.length,
          failedStep,
          hasInference: !!inferenceResult,
          hasTts:       !!ttsResult,
        },
      })).catch(() => {});
      return { eventId, eventType: "pipeline.run.completed" };
    });

    const finishedAt = Date.now();
    const result: PipelineRunResult = {
      runId,
      agentId:     input.agentId,
      taskType,
      modelId,
      steps:       allSteps,
      inference:   inferenceResult,
      tts:         ttsResult,
      compliance:  complianceResult,
      memory:      memoryResult,
      federation:  fedResult,
      status:      pipeStatus,
      failedStep,
      failReason,
      startedAt,
      finishedAt,
      totalDurationMs: finishedAt - startedAt,
    };

    runs.unshift(result);
    if (runs.length > MAX_RUNS) runs.pop();
    return result;
  }

  function getStatus(): PipelineStatusReport {
    const subsystems: PipelineSubsystemStatus[] = [
      { name: "model_registry",    label: "Bonsai Model Registry",   available: !!deps.modelRegistry },
      { name: "compliance_engine", label: "AI Compliance Engine",    available: !!deps.complianceEngine },
      { name: "context_memory",    label: "Bonsai Context Memory",   available: !!deps.contextMemory },
      { name: "inference_bridge",  label: "Pi-Agent Bridge",         available: !!deps.piAgentBridge },
      { name: "tts_runtime",       label: "Supertonic TTS",          available: !!deps.ttsRuntime },
      { name: "federated_network", label: "Federated AI Network",    available: !!deps.federatedNetwork },
    ];

    const recent = runs.slice(0, 20);
    const successCount = recent.filter((r) => r.status === "completed").length;
    const avgMs = recent.length > 0
      ? recent.reduce((s, r) => s + r.totalDurationMs, 0) / recent.length
      : 0;

    return {
      subsystems,
      recentRunCount: runs.length,
      successRate:    recent.length > 0 ? successCount / recent.length : 1,
      avgDurationMs:  Math.round(avgMs),
    };
  }

  return { run, getRun: (id: string) => runs.find((r) => r.runId === id) ?? null, listRuns: () => [...runs], getStatus };
}

// ── Zod schemas ───────────────────────────────────────────────────────────────

const PipelineRunSchema = z.object({
  agentId:              z.string().min(1),
  messages:             z.array(z.object({
    role:    z.enum(["system", "user", "assistant"]),
    content: z.string().min(1),
  })).min(1),
  taskType:             z.enum(["general", "coding", "reasoning", "summarization", "embedding"]).default("general"),
  enableTts:            z.boolean().default(false),
  ttsVoiceId:           z.string().optional(),
  enableFederationSync: z.boolean().default(false),
  latencyGoal:          z.enum(["realtime", "interactive", "batch"]).optional(),
  maxTokens:            z.number().int().positive().max(8192).optional(),
  preferredModelId:     z.string().optional(),
});

// ── Route registration ────────────────────────────────────────────────────────

export function registerPipelineRoutes(app: FastifyInstance, deps: PipelineRouteDeps): void {
  const orchestrator = createOrchestrator(deps);

  // POST /pipeline/run
  app.post("/pipeline/run", async (req, reply) => {
    const parsed = PipelineRunSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }
    try {
      const result = await orchestrator.run(parsed.data);
      return reply.status(result.status === "completed" ? 200 : result.status === "blocked" ? 403 : 500).send(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.status(500).send({ error: msg });
    }
  });

  // GET /pipeline/runs
  app.get("/pipeline/runs", async () => {
    const runs = orchestrator.listRuns();
    return { runs, total: runs.length };
  });

  // GET /pipeline/runs/:runId
  app.get<{ Params: { runId: string } }>("/pipeline/runs/:runId", async (req, reply) => {
    const result = orchestrator.getRun(req.params.runId);
    if (!result) return reply.status(404).send({ error: `Run ${req.params.runId} not found` });
    return result;
  });

  // GET /pipeline/status
  app.get("/pipeline/status", async () => orchestrator.getStatus());
}
