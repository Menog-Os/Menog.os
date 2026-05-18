import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { PolicyEngineApi } from "@menog-os/policy-engine";
import type { AgentRegistryApi } from "@menog-os/agent-kernel";
import type { ModelProviderRouterApi, CompletionMessage, ModelTaskType, LatencyGoal } from "@menog-os/ai-provider";

import { createAgentSessionManager } from "./agent-session-manager/index.ts";
import type { AgentSession, SessionCreateOptions, AgentSessionManagerApi } from "./agent-session-manager/index.ts";

import { createSessionProviderRouter, PromptPolicyDenied } from "./provider-router/index.ts";
import type { PromptResult } from "./provider-router/index.ts";

import { createSkillExecutionBridge } from "./skill-execution-bridge/index.ts";
import type { SkillDefinition, SkillOutput, SkillInput } from "./skill-execution-bridge/index.ts";

import { createRuntimeAgentHooks } from "./runtime-agent-hooks/index.ts";
import type { AgentHook, HookEvent, RegisterHookInput, RuntimeAgentHooksApi } from "./runtime-agent-hooks/index.ts";

// Re-export sub-module types for consumers
export type { AgentSession, SessionCreateOptions, SessionStatus } from "./agent-session-manager/index.ts";
export { SessionError, SessionErrorCode } from "./agent-session-manager/index.ts";
export type { PromptRequest, PromptResult } from "./provider-router/index.ts";
export { PromptPolicyDenied } from "./provider-router/index.ts";
export type { SkillDefinition, SkillInput, SkillOutput } from "./skill-execution-bridge/index.ts";
export { SkillError, SkillErrorCode } from "./skill-execution-bridge/index.ts";
export type { HookEvent, HookContext, AgentHook, RegisterHookInput } from "./runtime-agent-hooks/index.ts";

// ── Event types ───────────────────────────────────────────────────────────────

export const BridgeEventTypes = {
  AGENT_SESSION_CREATED: "agent.session.created",
  AGENT_SESSION_DESTROYED: "agent.session.destroyed",
  AGENT_PROMPT_STARTED: "agent.prompt.started",
  AGENT_PROMPT_COMPLETED: "agent.prompt.completed",
  SKILL_EXECUTION_STARTED: "skill.execution.started",
  SKILL_EXECUTION_COMPLETED: "skill.execution.completed",
} as const;

// ── Bridge options / API ──────────────────────────────────────────────────────

export interface PiAgentBridgeOptions {
  bus: EventBusApi;
  policyEngine: PolicyEngineApi;
  aiRouter: ModelProviderRouterApi;
  agentRegistry: AgentRegistryApi;
}

export interface PromptOptions {
  taskType?: ModelTaskType;
  latencyGoal?: LatencyGoal;
  maxTokens?: number;
  temperature?: number;
}

export interface ExecuteSkillOptions {
  params?: Record<string, unknown>;
}

export interface PiAgentBridgeApi {
  // ── Sessions ─────────────────────────────────────────────────────────────
  createSession(agentId: string, options?: SessionCreateOptions): Promise<AgentSession>;
  destroySession(sessionId: string): Promise<void>;
  getSession(sessionId: string): AgentSession | null;
  listSessions(): readonly AgentSession[];
  listActiveSessions(): readonly AgentSession[];
  sessionStats(): { total: number; active: number; completed: number; failed: number };

  // ── Prompts ──────────────────────────────────────────────────────────────
  prompt(sessionId: string, messages: CompletionMessage[], options?: PromptOptions): Promise<PromptResult>;

  // ── Skills ───────────────────────────────────────────────────────────────
  registerSkill(definition: SkillDefinition): void;
  unregisterSkill(skillId: string): void;
  executeSkill(sessionId: string, skillId: string, options?: ExecuteSkillOptions): Promise<SkillOutput>;
  listSkills(): readonly SkillDefinition[];

  // ── Hooks ─────────────────────────────────────────────────────────────────
  registerHook(input: RegisterHookInput): string;
  unregisterHook(hookId: string): void;
  listHooks(): readonly AgentHook[];

  // ── Internals (exposed for daemon routes) ─────────────────────────────────
  readonly sessions: AgentSessionManagerApi;
  readonly hooks: RuntimeAgentHooksApi;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createPiAgentBridge(options: PiAgentBridgeOptions): PiAgentBridgeApi {
  const { bus, policyEngine, aiRouter, agentRegistry } = options;

  const sessionManager = createAgentSessionManager();
  const providerRouter = createSessionProviderRouter(aiRouter, policyEngine);
  const skillBridge = createSkillExecutionBridge(policyEngine);
  const hooks = createRuntimeAgentHooks();

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "pi-agent-bridge", priority, payload, correlationId }),
    ).catch(() => {});
  }

  function assertAgentExists(agentId: string): void {
    const agent = agentRegistry.getAgent(agentId);
    if (!agent) throw new Error(`Agent ${agentId} not registered`);
  }

  return {
    sessions: sessionManager,
    hooks,

    async createSession(agentId, options = {}) {
      assertAgentExists(agentId);

      const session = sessionManager.create(agentId, options);

      emit(
        BridgeEventTypes.AGENT_SESSION_CREATED,
        {
          sessionId: session.id,
          agentId,
          correlationId: session.correlationId,
          preferredProvider: session.preferredProvider,
          startedAt: session.startedAt,
        },
        "normal",
        session.correlationId,
      );

      await hooks.fire("session.created", {
        sessionId: session.id,
        agentId,
        correlationId: session.correlationId,
        data: { session },
      });

      return session;
    },

    async destroySession(sessionId) {
      const session = sessionManager.get(sessionId);
      if (!session) return;

      await hooks.fire("session.destroyed", {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        data: null,
      });

      emit(
        BridgeEventTypes.AGENT_SESSION_DESTROYED,
        { sessionId, agentId: session.agentId, correlationId: session.correlationId },
        "normal",
        session.correlationId,
      );

      sessionManager.destroy(sessionId);
    },

    getSession(sessionId) {
      return sessionManager.get(sessionId);
    },

    listSessions() {
      return sessionManager.list();
    },

    listActiveSessions() {
      return sessionManager.listActive();
    },

    sessionStats() {
      return sessionManager.stats();
    },

    async prompt(sessionId, messages, options = {}) {
      const session = sessionManager.getOrThrow(sessionId);

      const promptPayload = {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        messageCount: messages.length,
        taskType: options.taskType ?? "general",
      };

      await hooks.fire("prompt.before", {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        data: promptPayload,
      });

      emit(
        BridgeEventTypes.AGENT_PROMPT_STARTED,
        promptPayload,
        "normal",
        session.correlationId,
      );

      let result: PromptResult;
      try {
        result = await providerRouter.complete({
          sessionId,
          agentId: session.agentId,
          correlationId: session.correlationId,
          messages,
          taskType: options.taskType,
          latencyGoal: options.latencyGoal,
          preferredProvider: session.preferredProvider,
          maxTokens: options.maxTokens,
          temperature: options.temperature,
        });
      } catch (err) {
        sessionManager.fail(sessionId);

        const reason = err instanceof PromptPolicyDenied ? err.reason : String(err);
        emit(
          BridgeEventTypes.AGENT_PROMPT_COMPLETED,
          { ...promptPayload, success: false, reason },
          "high",
          session.correlationId,
        );
        throw err;
      }

      sessionManager.incrementPrompt(sessionId);

      const completedPayload = {
        ...promptPayload,
        success: true,
        provider: result.response.provider,
        durationMs: result.durationMs,
        promptTokens: result.response.usage.promptTokens,
        completionTokens: result.response.usage.completionTokens,
      };

      emit(
        BridgeEventTypes.AGENT_PROMPT_COMPLETED,
        completedPayload,
        "normal",
        session.correlationId,
      );

      await hooks.fire("prompt.after", {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        data: { result },
      });

      return result;
    },

    registerSkill(definition) {
      skillBridge.register(definition);
    },

    unregisterSkill(skillId) {
      skillBridge.unregister(skillId);
    },

    async executeSkill(sessionId, skillId, options = {}) {
      const session = sessionManager.getOrThrow(sessionId);

      const skillPayload = {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        skillId,
      };

      await hooks.fire("skill.before", {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        data: skillPayload,
      });

      emit(
        BridgeEventTypes.SKILL_EXECUTION_STARTED,
        skillPayload,
        "normal",
        session.correlationId,
      );

      const input: SkillInput = {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        params: options.params ?? {},
      };

      const output = await skillBridge.execute(skillId, input);

      sessionManager.incrementSkill(sessionId);

      emit(
        BridgeEventTypes.SKILL_EXECUTION_COMPLETED,
        {
          ...skillPayload,
          success: output.success,
          durationMs: output.durationMs,
          error: output.error,
        },
        output.success ? "normal" : "high",
        session.correlationId,
      );

      await hooks.fire("skill.after", {
        sessionId,
        agentId: session.agentId,
        correlationId: session.correlationId,
        data: { skillId, output },
      });

      return output;
    },

    listSkills() {
      return skillBridge.listSkills();
    },

    registerHook(input) {
      return hooks.register(input);
    },

    unregisterHook(hookId) {
      hooks.unregister(hookId);
    },

    listHooks() {
      return hooks.listHooks();
    },
  };
}
