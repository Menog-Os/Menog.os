import { createId } from "@menog-os/shared-types";

// ── Hook model ────────────────────────────────────────────────────────────────

export type HookEvent =
  | "session.created"
  | "session.destroyed"
  | "prompt.before"
  | "prompt.after"
  | "skill.before"
  | "skill.after";

export interface HookContext {
  readonly event: HookEvent;
  readonly sessionId: string;
  readonly agentId: string;
  readonly correlationId: string;
  readonly data: unknown;
}

export interface AgentHook {
  readonly id: string;
  readonly event: HookEvent;
  readonly handler: (context: HookContext) => void | Promise<void>;
}

export interface RegisterHookInput {
  event: HookEvent;
  handler: AgentHook["handler"];
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface RuntimeAgentHooksApi {
  register(input: RegisterHookInput): string;
  unregister(hookId: string): void;
  fire(event: HookEvent, context: Omit<HookContext, "event">): Promise<void>;
  listHooks(): readonly AgentHook[];
  listHooksForEvent(event: HookEvent): readonly AgentHook[];
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createRuntimeAgentHooks(): RuntimeAgentHooksApi {
  const hooks = new Map<string, AgentHook>();

  return {
    register({ event, handler }) {
      const id = createId("hook");
      hooks.set(id, { id, event, handler });
      return id;
    },

    unregister(hookId) {
      hooks.delete(hookId);
    },

    async fire(event, context) {
      const full: HookContext = { event, ...context };
      for (const hook of hooks.values()) {
        if (hook.event !== event) continue;
        try {
          await hook.handler(full);
        } catch {
          // Hook errors are isolated — a bad hook must not block the pipeline
        }
      }
    },

    listHooks() {
      return [...hooks.values()];
    },

    listHooksForEvent(event) {
      return [...hooks.values()].filter((h) => h.event === event);
    },
  };
}
