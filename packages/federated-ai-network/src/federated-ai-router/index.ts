// Federated AI router: local-first inference with optional federation fallback.
// Strategy precedence: local_only → local_first → best_available → federated.
// Offline-first: all strategies degrade gracefully when no peers are reachable.

import { createId } from "@menog-os/shared-types";
import type { TrustLevel } from "../trust-aware-routing/index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export type RoutingStrategy =
  | "local_only"       // never federate — hard local constraint
  | "local_first"      // prefer local; federate only if local unavailable
  | "best_available"   // score local + peers; pick highest composite score
  | "federated";       // always route to a peer (for offloading large models)

export type RouteOutcome =
  | "local"
  | "federated"
  | "local_fallback"   // tried peer, fell back to local
  | "unavailable";     // no route available (offline or no trust)

export interface FederatedRouteRequest {
  readonly requestId?: string;
  readonly agentId: string;
  readonly modelId: string;
  readonly backend?: string;
  readonly taskType?: string;
  readonly strategy?: RoutingStrategy;
  readonly minTrustLevel?: TrustLevel;
  readonly correlationId?: string;
}

export interface RouteDecision {
  readonly requestId: string;
  readonly outcome: RouteOutcome;
  readonly selectedPeerId: string | null;  // null = local
  readonly reason: string;
  readonly candidateCount: number;
  readonly routedAt: number;
  readonly correlationId: string;
}

export interface PeerRouteStats {
  readonly peerId: string;
  readonly successCount: number;
  readonly failureCount: number;
  readonly successRate: number;
  readonly avgLatencyMs: number | null;
  readonly lastRoutedAt: number | null;
}

export interface RouterStats {
  readonly totalRequests: number;
  readonly localRoutes: number;
  readonly federatedRoutes: number;
  readonly fallbackRoutes: number;
  readonly unavailableRoutes: number;
  readonly federationRate: number;
  readonly peers: readonly PeerRouteStats[];
}

// Injected peer snapshot for routing decisions (no circular dep on discovery)
export interface RoutablePeer {
  readonly id: string;
  readonly modelIds: readonly string[];
  readonly isReachable: boolean;
  readonly latencyMs: number | null;
}

export interface FederatedAiRouterOptions {
  readonly defaultStrategy?: RoutingStrategy;
  readonly defaultMinTrustLevel?: TrustLevel;
  /** Whether local node has a functioning AI runtime. Default true. */
  readonly localAvailable?: boolean;
}

export interface FederatedAiRouterApi {
  /** Core routing decision. Callers supply the current peer snapshot. */
  route(
    request: FederatedRouteRequest,
    peers: readonly RoutablePeer[],
    trustScoreFn: (peerId: string) => number,
  ): RouteDecision;

  /** Report the result of an attempt (used to track per-peer success rates). */
  recordOutcome(peerId: string | null, success: boolean, latencyMs: number): void;

  /** Update local availability (e.g. model unloaded). */
  setLocalAvailable(available: boolean): void;

  getStats(): RouterStats;
  getPeerStats(peerId: string): PeerRouteStats | null;
}

// ── Factory ───────────────────────────────────────────────────────────────────

const TRUST_THRESHOLD: Record<TrustLevel, number> = {
  none: 0, low: 0.25, medium: 0.50, high: 0.75, full: 1.00,
};

export function createFederatedAiRouter(
  options: FederatedAiRouterOptions = {},
): FederatedAiRouterApi {
  const {
    defaultStrategy      = "local_first",
    defaultMinTrustLevel = "low",
  } = options;

  let localAvailable = options.localAvailable ?? true;

  let totalRequests  = 0;
  let localRoutes    = 0;
  let federatedRoutes = 0;
  let fallbackRoutes  = 0;
  let unavailableRoutes = 0;

  const peerStats = new Map<string, {
    successCount: number;
    failureCount: number;
    totalLatencyMs: number;
    latencySamples: number;
    lastRoutedAt: number | null;
  }>();

  function ensurePeerStats(peerId: string) {
    if (!peerStats.has(peerId)) {
      peerStats.set(peerId, {
        successCount: 0, failureCount: 0,
        totalLatencyMs: 0, latencySamples: 0, lastRoutedAt: null,
      });
    }
    return peerStats.get(peerId)!;
  }

  function successRate(peerId: string): number {
    const s = peerStats.get(peerId);
    if (!s) return 0.5; // unknown — optimistic default
    const total = s.successCount + s.failureCount;
    return total > 0 ? s.successCount / total : 0.5;
  }

  function compositeScore(
    peer: RoutablePeer,
    trustScore: number,
    minTrust: number,
  ): number {
    if (!peer.isReachable) return -1;
    if (trustScore < minTrust) return -1;
    const avail = successRate(peer.id);
    const lat = peer.latencyMs !== null ? 1 / (1 + peer.latencyMs / 500) : 0.3;
    return trustScore * 0.45 + avail * 0.30 + lat * 0.25;
  }

  function selectPeer(
    peers: readonly RoutablePeer[],
    modelId: string,
    trustScoreFn: (id: string) => number,
    minTrustLevel: TrustLevel,
  ): RoutablePeer | null {
    const minTrust = TRUST_THRESHOLD[minTrustLevel];
    const capable  = peers.filter((p) => p.modelIds.includes(modelId) || p.modelIds.length === 0);

    let best: RoutablePeer | null = null;
    let bestScore = -1;
    for (const p of capable) {
      const score = compositeScore(p, trustScoreFn(p.id), minTrust);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return best;
  }

  return {
    route(request, peers, trustScoreFn) {
      totalRequests++;
      const requestId    = request.requestId ?? createId("rreq");
      const strategy     = request.strategy     ?? defaultStrategy;
      const minTrust     = request.minTrustLevel ?? defaultMinTrustLevel;
      const correlationId = request.correlationId ?? requestId;

      const reachable = peers.filter((p) => p.isReachable);

      // local_only: never federate
      if (strategy === "local_only") {
        if (localAvailable) {
          localRoutes++;
          return { requestId, outcome: "local", selectedPeerId: null, reason: "strategy=local_only", candidateCount: 0, routedAt: Date.now(), correlationId };
        }
        unavailableRoutes++;
        return { requestId, outcome: "unavailable", selectedPeerId: null, reason: "local unavailable, strategy=local_only forbids federation", candidateCount: 0, routedAt: Date.now(), correlationId };
      }

      // local_first: use local if available
      if (strategy === "local_first" && localAvailable) {
        localRoutes++;
        return { requestId, outcome: "local", selectedPeerId: null, reason: "local_first: local runtime available", candidateCount: reachable.length, routedAt: Date.now(), correlationId };
      }

      // federated / best_available / local_first (local unavailable): pick peer
      const peer = selectPeer(reachable, request.modelId, trustScoreFn, minTrust);

      if (peer) {
        if (strategy === "local_first" && !localAvailable) {
          fallbackRoutes++;
          return { requestId, outcome: "local_fallback", selectedPeerId: peer.id, reason: "local unavailable, falling back to peer", candidateCount: reachable.length, routedAt: Date.now(), correlationId };
        }
        federatedRoutes++;
        return { requestId, outcome: "federated", selectedPeerId: peer.id, reason: `strategy=${strategy}: peer selected by trust+availability score`, candidateCount: reachable.length, routedAt: Date.now(), correlationId };
      }

      // Nothing available — try local as last resort
      if (localAvailable && strategy !== "federated") {
        fallbackRoutes++;
        return { requestId, outcome: "local_fallback", selectedPeerId: null, reason: "no trusted peer available, using local as fallback", candidateCount: 0, routedAt: Date.now(), correlationId };
      }

      unavailableRoutes++;
      return { requestId, outcome: "unavailable", selectedPeerId: null, reason: "no local or federated route available (offline)", candidateCount: reachable.length, routedAt: Date.now(), correlationId };
    },

    recordOutcome(peerId, success, latencyMs) {
      const id = peerId ?? "__local__";
      const s = ensurePeerStats(id);
      if (success) s.successCount++;
      else s.failureCount++;
      s.totalLatencyMs += latencyMs;
      s.latencySamples++;
      s.lastRoutedAt = Date.now();
    },

    setLocalAvailable(available) {
      localAvailable = available;
    },

    getStats() {
      return {
        totalRequests,
        localRoutes,
        federatedRoutes,
        fallbackRoutes,
        unavailableRoutes,
        federationRate: totalRequests > 0 ? federatedRoutes / totalRequests : 0,
        peers: Array.from(peerStats.entries()).map(([peerId, s]) => ({
          peerId,
          successCount: s.successCount,
          failureCount: s.failureCount,
          successRate: (s.successCount + s.failureCount) > 0
            ? s.successCount / (s.successCount + s.failureCount) : 0,
          avgLatencyMs: s.latencySamples > 0
            ? Math.round(s.totalLatencyMs / s.latencySamples) : null,
          lastRoutedAt: s.lastRoutedAt,
        })),
      };
    },

    getPeerStats(peerId) {
      const s = peerStats.get(peerId);
      if (!s) return null;
      return {
        peerId,
        successCount: s.successCount,
        failureCount: s.failureCount,
        successRate: (s.successCount + s.failureCount) > 0
          ? s.successCount / (s.successCount + s.failureCount) : 0,
        avgLatencyMs: s.latencySamples > 0
          ? Math.round(s.totalLatencyMs / s.latencySamples) : null,
        lastRoutedAt: s.lastRoutedAt,
      };
    },
  };
}
