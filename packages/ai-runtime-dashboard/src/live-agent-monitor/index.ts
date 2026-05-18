// ── Types ─────────────────────────────────────────────────────────────────────

export interface AgentRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly state: string;
  readonly capabilities: readonly string[];
  readonly version: string;
  readonly createdAt: number;
  readonly lastActiveAt: number | null;
}

export interface SessionRecord {
  readonly id: string;
  readonly agentId: string;
  readonly status: string;
  readonly startedAt: number;
  readonly lastActiveAt: number;
  readonly promptCount: number;
  readonly skillCount: number;
}

export interface EventRecord {
  readonly id: string;
  readonly type: string;
  readonly timestamp: number;
  readonly source: string;
  readonly correlationId: string;
  readonly payload: Record<string, unknown>;
}

export interface AgentMonitorEntry {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly state: string;
  readonly capabilities: readonly string[];
  readonly version: string;
  readonly createdAt: number;
  readonly lastActiveAt: number | null;
  readonly activeSessions: number;
  readonly totalSessions: number;
  readonly totalPrompts: number;
  readonly totalSkills: number;
  readonly recentEventTypes: readonly string[];
  readonly isIdle: boolean;
  readonly idleSinceMs: number | null;
}

export interface AgentMonitorSummary {
  readonly totalAgents: number;
  readonly activeAgents: number;
  readonly idleAgents: number;
  readonly stoppedAgents: number;
  readonly totalActiveSessions: number;
  readonly totalPrompts: number;
  readonly agents: readonly AgentMonitorEntry[];
}

// ── Builder ───────────────────────────────────────────────────────────────────

const IDLE_THRESHOLD_MS = 60_000;

export function buildAgentMonitor(
  agents: AgentRecord[],
  sessions: SessionRecord[],
  events: EventRecord[],
  now: number = Date.now(),
): AgentMonitorSummary {
  // Index sessions by agentId
  const sessionsByAgent = new Map<string, SessionRecord[]>();
  for (const s of sessions) {
    if (!sessionsByAgent.has(s.agentId)) sessionsByAgent.set(s.agentId, []);
    sessionsByAgent.get(s.agentId)!.push(s);
  }

  // Recent events by agentId (last 10 per agent)
  const recentEventsByAgent = new Map<string, string[]>();
  for (const ev of events.slice(-200)) {
    const aid = (ev.payload["agentId"] as string | undefined) ?? "";
    if (!aid) continue;
    if (!recentEventsByAgent.has(aid)) recentEventsByAgent.set(aid, []);
    const list = recentEventsByAgent.get(aid)!;
    if (list.length < 10) list.push(ev.type);
  }

  const entries: AgentMonitorEntry[] = agents.map((agent) => {
    const agentSessions = sessionsByAgent.get(agent.id) ?? [];
    const activeSessions = agentSessions.filter(
      (s) => s.status === "active" || s.status === "idle",
    ).length;
    const totalPrompts = agentSessions.reduce((s, ss) => s + ss.promptCount, 0);
    const totalSkills = agentSessions.reduce((s, ss) => s + ss.skillCount, 0);
    const recentEventTypes = recentEventsByAgent.get(agent.id) ?? [];

    const lastActive = agent.lastActiveAt;
    const idleSinceMs = lastActive !== null ? now - lastActive : null;
    const isIdle = idleSinceMs !== null && idleSinceMs > IDLE_THRESHOLD_MS;

    return {
      id: agent.id,
      name: agent.name,
      type: agent.type,
      state: agent.state,
      capabilities: agent.capabilities,
      version: agent.version,
      createdAt: agent.createdAt,
      lastActiveAt: lastActive,
      activeSessions,
      totalSessions: agentSessions.length,
      totalPrompts,
      totalSkills,
      recentEventTypes,
      isIdle,
      idleSinceMs,
    };
  });

  const activeAgents = entries.filter((e) => e.state === "ACTIVE" && !e.isIdle).length;
  const idleAgents = entries.filter((e) => e.state === "ACTIVE" && e.isIdle).length;
  const stoppedAgents = entries.filter((e) => e.state === "STOPPED" || e.state === "PAUSED").length;

  return {
    totalAgents: agents.length,
    activeAgents,
    idleAgents,
    stoppedAgents,
    totalActiveSessions: entries.reduce((s, e) => s + e.activeSessions, 0),
    totalPrompts: entries.reduce((s, e) => s + e.totalPrompts, 0),
    agents: entries.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0)),
  };
}
