import { createId, createCorrelationId } from "@menog-os/shared-types";

// ── Session model ─────────────────────────────────────────────────────────────

export type SessionStatus = "active" | "idle" | "completed" | "failed";

export interface AgentSession {
  readonly id: string;
  readonly agentId: string;
  readonly correlationId: string;
  readonly startedAt: number;
  readonly lastActiveAt: number;
  readonly status: SessionStatus;
  readonly promptCount: number;
  readonly skillCount: number;
  readonly preferredProvider: string | null;
}

export interface SessionCreateOptions {
  preferredProvider?: string;
}

// ── Error ─────────────────────────────────────────────────────────────────────

export class SessionError extends Error {
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = "SessionError";
    this.code = code;
  }
}

export const SessionErrorCode = {
  SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
  SESSION_NOT_ACTIVE: "SESSION_NOT_ACTIVE",
} as const;

export type SessionErrorCode = (typeof SessionErrorCode)[keyof typeof SessionErrorCode];

// ── API ───────────────────────────────────────────────────────────────────────

export interface AgentSessionManagerApi {
  create(agentId: string, options?: SessionCreateOptions): AgentSession;
  get(sessionId: string): AgentSession | null;
  getOrThrow(sessionId: string): AgentSession;
  list(): readonly AgentSession[];
  listActive(): readonly AgentSession[];
  touch(sessionId: string): void;
  incrementPrompt(sessionId: string): void;
  incrementSkill(sessionId: string): void;
  complete(sessionId: string): void;
  fail(sessionId: string): void;
  destroy(sessionId: string): boolean;
  stats(): { total: number; active: number; completed: number; failed: number };
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createAgentSessionManager(): AgentSessionManagerApi {
  const sessions = new Map<string, AgentSession>();

  function update(id: string, patch: Partial<Omit<AgentSession, "id" | "agentId" | "correlationId" | "startedAt">>): void {
    const existing = sessions.get(id);
    if (!existing) return;
    sessions.set(id, Object.freeze({ ...existing, ...patch }));
  }

  return {
    create(agentId, options = {}) {
      const session: AgentSession = Object.freeze({
        id: createId("ses"),
        agentId,
        correlationId: createCorrelationId(),
        startedAt: Date.now(),
        lastActiveAt: Date.now(),
        status: "active",
        promptCount: 0,
        skillCount: 0,
        preferredProvider: options.preferredProvider ?? null,
      });
      sessions.set(session.id, session);
      return session;
    },

    get(sessionId) {
      return sessions.get(sessionId) ?? null;
    },

    getOrThrow(sessionId) {
      const s = sessions.get(sessionId);
      if (!s) throw new SessionError("SESSION_NOT_FOUND", `Session ${sessionId} not found`);
      return s;
    },

    list() {
      return [...sessions.values()];
    },

    listActive() {
      return [...sessions.values()].filter((s) => s.status === "active" || s.status === "idle");
    },

    touch(sessionId) {
      update(sessionId, { lastActiveAt: Date.now(), status: "active" });
    },

    incrementPrompt(sessionId) {
      const s = sessions.get(sessionId);
      if (!s) return;
      update(sessionId, { promptCount: s.promptCount + 1, lastActiveAt: Date.now() });
    },

    incrementSkill(sessionId) {
      const s = sessions.get(sessionId);
      if (!s) return;
      update(sessionId, { skillCount: s.skillCount + 1, lastActiveAt: Date.now() });
    },

    complete(sessionId) {
      update(sessionId, { status: "completed" });
    },

    fail(sessionId) {
      update(sessionId, { status: "failed" });
    },

    destroy(sessionId) {
      return sessions.delete(sessionId);
    },

    stats() {
      const all = [...sessions.values()];
      return {
        total: all.length,
        active: all.filter((s) => s.status === "active" || s.status === "idle").length,
        completed: all.filter((s) => s.status === "completed").length,
        failed: all.filter((s) => s.status === "failed").length,
      };
    },
  };
}
