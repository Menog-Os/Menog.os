// ── Types ─────────────────────────────────────────────────────────────────────

export type DecisionVerdict = "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";

export interface DecisionRecord {
  readonly id: string;
  readonly timestamp: number;
  readonly agentId: string;
  readonly capability: string;
  readonly resource: string;
  readonly verdict: DecisionVerdict;
  readonly reason: string;
  readonly policyId: string | null;
  readonly ruleId: string | null;
  readonly riskLevel: string;
}

export interface DecisionFlowRow {
  readonly capability: string;
  readonly allowCount: number;
  readonly denyCount: number;
  readonly approvalCount: number;
  readonly totalCount: number;
  readonly denyRate: number;
  readonly lastDecisionAt: number;
  readonly recentDecisions: readonly DecisionRecord[];
}

export interface DecisionGraph {
  readonly totalDecisions: number;
  readonly allowCount: number;
  readonly denyCount: number;
  readonly approvalCount: number;
  readonly denyRate: number;
  readonly uniqueCapabilities: number;
  readonly uniqueAgents: number;
  readonly byCapability: readonly DecisionFlowRow[];
  readonly recentDenials: readonly DecisionRecord[];
}

// ── Builder ───────────────────────────────────────────────────────────────────

export function buildDecisionGraph(decisions: DecisionRecord[]): DecisionGraph {
  if (decisions.length === 0) {
    return {
      totalDecisions: 0,
      allowCount: 0,
      denyCount: 0,
      approvalCount: 0,
      denyRate: 0,
      uniqueCapabilities: 0,
      uniqueAgents: 0,
      byCapability: [],
      recentDenials: [],
    };
  }

  let allowCount = 0;
  let denyCount = 0;
  let approvalCount = 0;

  const capMap = new Map<string, {
    allow: number; deny: number; approval: number; lastAt: number; recent: DecisionRecord[];
  }>();
  const agentSet = new Set<string>();

  for (const d of decisions) {
    agentSet.add(d.agentId);

    if (d.verdict === "ALLOW") allowCount++;
    else if (d.verdict === "DENY") denyCount++;
    else if (d.verdict === "REQUIRE_USER_APPROVAL") approvalCount++;

    if (!capMap.has(d.capability)) {
      capMap.set(d.capability, { allow: 0, deny: 0, approval: 0, lastAt: 0, recent: [] });
    }
    const cap = capMap.get(d.capability)!;
    if (d.verdict === "ALLOW") cap.allow++;
    else if (d.verdict === "DENY") cap.deny++;
    else cap.approval++;

    if (d.timestamp > cap.lastAt) cap.lastAt = d.timestamp;
    if (cap.recent.length < 5) cap.recent.push(d);
  }

  const byCapability: DecisionFlowRow[] = Array.from(capMap.entries())
    .map(([capability, c]) => {
      const total = c.allow + c.deny + c.approval;
      return {
        capability,
        allowCount: c.allow,
        denyCount: c.deny,
        approvalCount: c.approval,
        totalCount: total,
        denyRate: total > 0 ? c.deny / total : 0,
        lastDecisionAt: c.lastAt,
        recentDecisions: c.recent,
      };
    })
    .sort((a, b) => b.totalCount - a.totalCount);

  const total = decisions.length;
  const recentDenials = decisions
    .filter((d) => d.verdict === "DENY")
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 20);

  return {
    totalDecisions: total,
    allowCount,
    denyCount,
    approvalCount,
    denyRate: total > 0 ? denyCount / total : 0,
    uniqueCapabilities: capMap.size,
    uniqueAgents: agentSet.size,
    byCapability,
    recentDenials,
  };
}
