import type { PolicyEngineApi, EvaluationRequest } from "@menog-os/policy-engine";
import type {
  ModelProviderRouterApi,
  CompletionMessage,
  CompletionResponse,
  ModelTaskType,
  LatencyGoal,
  RoutingDecision,
} from "@menog-os/ai-provider";

// ── Prompt request / result ───────────────────────────────────────────────────

export interface PromptRequest {
  sessionId: string;
  agentId: string;
  correlationId: string;
  messages: CompletionMessage[];
  taskType?: ModelTaskType;
  latencyGoal?: LatencyGoal;
  preferredProvider?: string | null;
  maxTokens?: number;
  temperature?: number;
}

export interface PromptResult {
  readonly response: CompletionResponse;
  readonly routingDecision: RoutingDecision;
  readonly durationMs: number;
  readonly policyVerdict: "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";
}

export interface PromptPolicyDeniedError extends Error {
  readonly code: "PROMPT_POLICY_DENIED";
  readonly verdict: "DENY" | "REQUIRE_USER_APPROVAL";
  readonly reason: string;
}

export class PromptPolicyDenied extends Error implements PromptPolicyDeniedError {
  readonly code = "PROMPT_POLICY_DENIED" as const;
  readonly verdict: "DENY" | "REQUIRE_USER_APPROVAL";
  readonly reason: string;

  constructor(verdict: "DENY" | "REQUIRE_USER_APPROVAL", reason: string) {
    super(`Prompt blocked by policy: ${reason}`);
    this.name = "PromptPolicyDenied";
    this.verdict = verdict;
    this.reason = reason;
  }
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface SessionProviderRouterApi {
  complete(request: PromptRequest): Promise<PromptResult>;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createSessionProviderRouter(
  aiRouter: ModelProviderRouterApi,
  policyEngine: PolicyEngineApi,
): SessionProviderRouterApi {
  return {
    async complete(request) {
      // Policy gate before any provider is touched
      const evalRequest: EvaluationRequest = {
        agentId: request.agentId,
        action: "complete",
        capability: "ai.prompt.complete",
        resource: `agent://${request.agentId}/session/${request.sessionId}`,
        context: {
          sessionId: request.sessionId,
          taskType: request.taskType ?? "general",
        },
        correlationId: request.correlationId,
      };

      const decision = policyEngine.evaluate(evalRequest);

      if (decision.verdict !== "ALLOW") {
        throw new PromptPolicyDenied(decision.verdict, decision.reason);
      }

      const start = Date.now();

      const { response, decision: routingDecision } = await aiRouter.routedComplete({
        taskType: request.taskType ?? "general",
        latencyGoal: request.latencyGoal ?? "interactive",
        preferredProvider: request.preferredProvider ?? undefined,
        completionRequest: {
          messages: request.messages,
          maxTokens: request.maxTokens,
          temperature: request.temperature,
          correlationId: request.correlationId,
        },
      });

      return {
        response,
        routingDecision,
        durationMs: Date.now() - start,
        policyVerdict: "ALLOW",
      };
    },
  };
}
