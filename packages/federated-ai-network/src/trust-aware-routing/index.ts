// Trust graph for federated peer routing.
// Models directed trust relationships between peers with transitive decay.
// Trust is local-first: this node's trust assignments are authoritative.

import { createId } from "@menog-os/shared-types";

// ── Types ─────────────────────────────────────────────────────────────────────

export type TrustLevel = "none" | "low" | "medium" | "high" | "full";

export const TRUST_SCORES: Record<TrustLevel, number> = {
  none:   0.00,
  low:    0.25,
  medium: 0.50,
  high:   0.75,
  full:   1.00,
};

// Transitive trust decays by this factor per hop
const TRANSITIVE_DECAY = 0.6;

export interface TrustEdge {
  readonly id: string;
  readonly fromPeerId: string;
  readonly toPeerId: string;
  readonly level: TrustLevel;
  readonly score: number;        // 0–1
  readonly establishedAt: number;
  readonly updatedAt: number;
  readonly reason: string;
}

export interface RoutingScore {
  readonly peerId: string;
  readonly trustScore: number;
  readonly availabilityScore: number;
  readonly latencyScore: number;
  readonly capabilityScore: number;
  readonly compositeScore: number;
  readonly selected: boolean;
}

export interface RoutingCandidate {
  readonly peerId: string;
  readonly latencyMs: number | null;
  readonly successRate: number;       // 0–1
  readonly hasRequiredModel: boolean;
  readonly isReachable: boolean;
}

export interface TrustAwareRoutingApi {
  // ── Trust management ─────────────────────────────────────────────────────
  setTrust(fromPeerId: string, toPeerId: string, level: TrustLevel, reason?: string): TrustEdge;
  removeTrust(fromPeerId: string, toPeerId: string): boolean;
  getTrust(fromPeerId: string, toPeerId: string): TrustEdge | null;
  getTrustScore(fromPeerId: string, toPeerId: string): number;

  /** Transitive trust: trust score decayed across intermediate peers. */
  getTransitiveTrustScore(fromPeerId: string, toPeerId: string, maxHops?: number): number;

  listEdges(): readonly TrustEdge[];
  listEdgesFrom(peerId: string): readonly TrustEdge[];

  // ── Routing ──────────────────────────────────────────────────────────────

  /** Score and rank candidates. The highest-composite-score reachable peer wins.
   *  localPeerId is this node's own id (always excluded from candidates). */
  rankCandidates(
    localPeerId: string,
    candidates: readonly RoutingCandidate[],
    minTrustLevel?: TrustLevel,
  ): RoutingScore[];

  /** Select the best peer from candidates, or null if none pass the trust bar. */
  selectBest(
    localPeerId: string,
    candidates: readonly RoutingCandidate[],
    minTrustLevel?: TrustLevel,
  ): string | null;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createTrustAwareRouting(): TrustAwareRoutingApi {
  // edges[fromId][toId] = TrustEdge
  const edges = new Map<string, Map<string, TrustEdge>>();

  function getEdgeMap(fromId: string): Map<string, TrustEdge> {
    if (!edges.has(fromId)) edges.set(fromId, new Map());
    return edges.get(fromId)!;
  }

  function computeTransitive(
    from: string,
    to: string,
    maxHops: number,
    visited: Set<string>,
  ): number {
    if (maxHops <= 0 || visited.has(from)) return 0;
    visited.add(from);

    const direct = edges.get(from)?.get(to);
    if (direct) return direct.score;

    // BFS one hop deeper
    const outgoing = edges.get(from);
    if (!outgoing) return 0;

    let best = 0;
    for (const [mid, edge] of outgoing) {
      if (visited.has(mid)) continue;
      const transitive = computeTransitive(mid, to, maxHops - 1, new Set(visited));
      const score = edge.score * TRANSITIVE_DECAY * transitive;
      if (score > best) best = score;
    }
    return best;
  }

  return {
    setTrust(fromPeerId, toPeerId, level, reason = "") {
      const map = getEdgeMap(fromPeerId);
      const existing = map.get(toPeerId);
      const edge: TrustEdge = {
        id:            existing?.id ?? createId("trst"),
        fromPeerId,
        toPeerId,
        level,
        score:         TRUST_SCORES[level],
        establishedAt: existing?.establishedAt ?? Date.now(),
        updatedAt:     Date.now(),
        reason,
      };
      map.set(toPeerId, edge);
      return edge;
    },

    removeTrust(fromPeerId, toPeerId) {
      return edges.get(fromPeerId)?.delete(toPeerId) ?? false;
    },

    getTrust(fromPeerId, toPeerId) {
      return edges.get(fromPeerId)?.get(toPeerId) ?? null;
    },

    getTrustScore(fromPeerId, toPeerId) {
      return edges.get(fromPeerId)?.get(toPeerId)?.score ?? 0;
    },

    getTransitiveTrustScore(fromPeerId, toPeerId, maxHops = 3) {
      return computeTransitive(fromPeerId, toPeerId, maxHops, new Set());
    },

    listEdges() {
      const result: TrustEdge[] = [];
      for (const map of edges.values()) {
        result.push(...map.values());
      }
      return result;
    },

    listEdgesFrom(peerId) {
      return Array.from(edges.get(peerId)?.values() ?? []);
    },

    rankCandidates(localPeerId, candidates, minTrustLevel = "low") {
      const minScore = TRUST_SCORES[minTrustLevel];

      return candidates
        .filter((c) => c.isReachable)
        .map((c): RoutingScore => {
          // Trust score — use transitive if no direct edge
          const directScore = this.getTrustScore(localPeerId, c.peerId);
          const trustScore = directScore > 0
            ? directScore
            : this.getTransitiveTrustScore(localPeerId, c.peerId);

          // Availability: based on recent success rate
          const availabilityScore = c.successRate;

          // Latency: sigmoid decay — 0ms → 1.0, 500ms → 0.5, 2000ms → ~0.2
          const latencyScore = c.latencyMs !== null
            ? 1 / (1 + c.latencyMs / 500)
            : 0.3;  // unknown latency = moderate score

          // Capability: binary — does it have the model?
          const capabilityScore = c.hasRequiredModel ? 1.0 : 0.0;

          const compositeScore =
            trustScore       * 0.40 +
            availabilityScore * 0.25 +
            capabilityScore  * 0.25 +
            latencyScore     * 0.10;

          return {
            peerId: c.peerId,
            trustScore,
            availabilityScore,
            latencyScore,
            capabilityScore,
            compositeScore: Math.round(compositeScore * 1000) / 1000,
            selected: false,
          };
        })
        .filter((s) => s.trustScore >= minScore)
        .sort((a, b) => b.compositeScore - a.compositeScore)
        .map((s, i) => ({ ...s, selected: i === 0 }));
    },

    selectBest(localPeerId, candidates, minTrustLevel = "low") {
      const ranked = this.rankCandidates(localPeerId, candidates, minTrustLevel);
      return ranked.find((r) => r.selected)?.peerId ?? null;
    },
  };
}
