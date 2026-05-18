import type { PolicyEngineApi, EvaluationRequest } from "@menog-os/policy-engine";

// ── Skill model ───────────────────────────────────────────────────────────────

export interface SkillInput {
  readonly sessionId: string;
  readonly agentId: string;
  readonly correlationId: string;
  readonly params: Record<string, unknown>;
}

export interface SkillOutput {
  readonly success: boolean;
  readonly result: unknown;
  readonly error: string | null;
  readonly durationMs: number;
}

export interface SkillDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly capability: string;
  readonly handler: (input: SkillInput) => Promise<SkillOutput>;
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class SkillError extends Error {
  readonly code: SkillErrorCode;

  constructor(code: SkillErrorCode, message: string) {
    super(message);
    this.name = "SkillError";
    this.code = code;
  }
}

export const SkillErrorCode = {
  SKILL_NOT_FOUND: "SKILL_NOT_FOUND",
  SKILL_POLICY_DENIED: "SKILL_POLICY_DENIED",
  SKILL_ALREADY_REGISTERED: "SKILL_ALREADY_REGISTERED",
} as const;

export type SkillErrorCode = (typeof SkillErrorCode)[keyof typeof SkillErrorCode];

// ── API ───────────────────────────────────────────────────────────────────────

export interface SkillExecutionBridgeApi {
  register(definition: SkillDefinition): void;
  unregister(skillId: string): void;
  execute(skillId: string, input: SkillInput): Promise<SkillOutput>;
  getSkill(skillId: string): SkillDefinition | null;
  listSkills(): readonly SkillDefinition[];
  hasSkill(skillId: string): boolean;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createSkillExecutionBridge(policyEngine: PolicyEngineApi): SkillExecutionBridgeApi {
  const skills = new Map<string, SkillDefinition>();

  return {
    register(definition) {
      if (skills.has(definition.id)) {
        throw new SkillError("SKILL_ALREADY_REGISTERED", `Skill ${definition.id} is already registered`);
      }
      skills.set(definition.id, definition);
    },

    unregister(skillId) {
      skills.delete(skillId);
    },

    async execute(skillId, input) {
      const definition = skills.get(skillId);
      if (!definition) {
        throw new SkillError("SKILL_NOT_FOUND", `Skill ${skillId} not registered`);
      }

      const evalRequest: EvaluationRequest = {
        agentId: input.agentId,
        action: "execute",
        capability: definition.capability,
        resource: `skill://${skillId}`,
        context: {
          sessionId: input.sessionId,
          skillId,
        },
        correlationId: input.correlationId,
      };

      const decision = policyEngine.evaluate(evalRequest);

      if (decision.verdict !== "ALLOW") {
        throw new SkillError(
          "SKILL_POLICY_DENIED",
          `Skill ${skillId} blocked by policy (${decision.verdict}): ${decision.reason}`,
        );
      }

      const start = Date.now();
      try {
        const output = await definition.handler(input);
        return { ...output, durationMs: Date.now() - start };
      } catch (err) {
        return {
          success: false,
          result: null,
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - start,
        };
      }
    },

    getSkill(skillId) {
      return skills.get(skillId) ?? null;
    },

    listSkills() {
      return [...skills.values()];
    },

    hasSkill(skillId) {
      return skills.has(skillId);
    },
  };
}
