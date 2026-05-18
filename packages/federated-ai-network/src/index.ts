// Federated sovereign AI runtime infrastructure.
// Coordinates: peer discovery → trust graph → model sync → AI routing → context sync.
// Federation is OPTIONAL and OFF by default — local-first is always the baseline.
// No cloud relay, no public endpoints. All peers are LAN-local.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import { createId } from "@menog-os/shared-types";

import { createRuntimePeerDiscovery } from "./runtime-peer-discovery/index.ts";
import type {
  RuntimePeerDiscoveryApi,
  PeerRecord,
  PeerRegistrationInput,
  PeerHealthUpdate,
  PeerCapabilities,
} from "./runtime-peer-discovery/index.ts";

import { createTrustAwareRouting } from "./trust-aware-routing/index.ts";
import type {
  TrustAwareRoutingApi,
  TrustEdge,
  TrustLevel,
  RoutingCandidate,
} from "./trust-aware-routing/index.ts";

import { createFederatedAiRouter } from "./federated-ai-router/index.ts";
import type {
  FederatedAiRouterApi,
  FederatedRouteRequest,
  RouteDecision,
  RouterStats,
  RoutingStrategy,
  RoutablePeer,
} from "./federated-ai-router/index.ts";

import { createEdgeModelSync } from "./edge-model-sync/index.ts";
import type {
  EdgeModelSyncApi,
  PeerModelInventory,
  ModelAvailabilityQuery,
  ModelAvailabilityResult,
} from "./edge-model-sync/index.ts";

import { createDistributedContextSync } from "./distributed-context-sync/index.ts";
import type {
  DistributedContextSyncApi,
  ContextSyncPolicy,
  ContextSyncPacket,
  SyncImportResult,
  LocalContextProvider,
  LocalContextWriter,
} from "./distributed-context-sync/index.ts";

// Re-export all sub-module types
export type {
  PeerRecord, PeerRegistrationInput, PeerHealthUpdate, PeerCapabilities,
  DiscoveryMethod, PeerStatus, PeerDiscoveryStats,
} from "./runtime-peer-discovery/index.ts";

export type {
  TrustLevel, TrustEdge, RoutingCandidate, RoutingScore,
} from "./trust-aware-routing/index.ts";
export { TRUST_SCORES } from "./trust-aware-routing/index.ts";

export type {
  RoutingStrategy, RouteDecision, RouteOutcome, RouterStats, RoutablePeer,
  PeerRouteStats, FederatedRouteRequest,
} from "./federated-ai-router/index.ts";

export type {
  PeerModelInventory, PeerModelEntry, ModelAvailabilityQuery, ModelAvailabilityResult,
  ModelSyncEntry, ModelSyncStatus, EdgeModelSyncStats,
} from "./edge-model-sync/index.ts";

export type {
  ContextSyncPolicy, ContextSyncPacket, SyncImportResult, ContextSyncRecord,
  SyncableContextEntry, LocalContextProvider, LocalContextWriter,
  DistributedContextSyncStats,
} from "./distributed-context-sync/index.ts";

// ── Federation event types ────────────────────────────────────────────────────

export const FederationEventTypes = {
  PEER_DISCOVERED:        "federation.peer.discovered",
  PEER_LOST:              "federation.peer.lost",
  PEER_HEALTH_CHANGED:    "federation.peer.health_changed",
  ROUTE_SELECTED:         "federation.route.selected",
  MODEL_SYNC_RECEIVED:    "federation.model_sync.received",
  CONTEXT_SYNC_COMPLETED: "federation.context_sync.completed",
  TRUST_UPDATED:          "federation.trust.updated",
} as const;

// ── Diagnostics ───────────────────────────────────────────────────────────────

export interface FederationDiagnostics {
  readonly enabled: boolean;
  readonly localPeerId: string;
  readonly localPeerName: string;
  readonly peerCount: number;
  readonly reachablePeers: number;
  readonly trustEdgeCount: number;
  readonly routerStats: RouterStats;
  readonly modelSyncStats: ReturnType<EdgeModelSyncApi["getStats"]>;
  readonly contextSyncStats: ReturnType<DistributedContextSyncApi["getStats"]>;
  readonly bootedAt: number | null;
  readonly offlineMode: boolean;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface FederatedAiNetworkOptions {
  bus: EventBusApi;
  /** Human-readable name for this node, shown to peers. */
  localPeerName?: string;
  /** Enable federation. Default false (local-only). */
  enabled?: boolean;
  /** Default routing strategy when federation is on. */
  defaultRoutingStrategy?: RoutingStrategy;
  /** Min trust level required to route to a peer. */
  minTrustLevel?: TrustLevel;
  /** Initial context sync policy overrides. */
  contextSyncPolicy?: Partial<ContextSyncPolicy>;
}

export interface FederatedAiNetworkApi {
  boot(): Promise<void>;
  shutdown(): Promise<void>;

  /** Enable or disable federation at runtime without restart. */
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;

  // ── Peer management ───────────────────────────────────────────────────────
  registerPeer(input: PeerRegistrationInput): PeerRecord;
  removePeer(peerId: string): boolean;
  updatePeerHealth(peerId: string, update: PeerHealthUpdate): PeerRecord | null;
  updatePeerCapabilities(peerId: string, caps: Partial<PeerCapabilities>): PeerRecord | null;
  getPeer(peerId: string): PeerRecord | null;
  listPeers(): readonly PeerRecord[];
  listReachablePeers(): readonly PeerRecord[];

  // ── Trust management ──────────────────────────────────────────────────────
  setTrust(toPeerId: string, level: TrustLevel, reason?: string): TrustEdge;
  removeTrust(toPeerId: string): boolean;
  getTrustScore(toPeerId: string): number;
  listTrustEdges(): readonly TrustEdge[];

  // ── AI routing ────────────────────────────────────────────────────────────
  route(request: FederatedRouteRequest): RouteDecision;
  recordRouteOutcome(peerId: string | null, success: boolean, latencyMs: number): void;
  setLocalAvailable(available: boolean): void;

  // ── Model sync ────────────────────────────────────────────────────────────
  publishLocalModels(inventory: Omit<PeerModelInventory, "publishedAt">): void;
  receiveModelInventory(inventory: PeerModelInventory): void;
  queryModelAvailability(query: ModelAvailabilityQuery): ModelAvailabilityResult[];

  // ── Context sync ──────────────────────────────────────────────────────────
  buildContextExport(
    targetPeerId: string,
    provider: LocalContextProvider,
    agentId?: string,
  ): ContextSyncPacket | null;

  receiveContextPacket(
    packet: ContextSyncPacket,
    writer: LocalContextWriter,
  ): SyncImportResult;

  updateContextSyncPolicy(patch: Partial<ContextSyncPolicy>): void;

  // ── Sub-systems (exposed for daemon routes) ───────────────────────────────
  readonly discovery: RuntimePeerDiscoveryApi;
  readonly trustGraph: TrustAwareRoutingApi;
  readonly router: FederatedAiRouterApi;
  readonly modelSync: EdgeModelSyncApi;
  readonly contextSync: DistributedContextSyncApi;

  getDiagnostics(): FederationDiagnostics;
  readonly localPeerId: string;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createFederatedAiNetwork(
  options: FederatedAiNetworkOptions,
): FederatedAiNetworkApi {
  const {
    bus,
    localPeerName         = "menog-os-node",
    enabled: initialEnabled = false,
    defaultRoutingStrategy  = "local_first",
    minTrustLevel           = "low",
    contextSyncPolicy,
  } = options;

  const localPeerId = createId("node");

  const discovery   = createRuntimePeerDiscovery();
  const trustGraph  = createTrustAwareRouting();
  const router      = createFederatedAiRouter({ defaultStrategy: defaultRoutingStrategy });
  const modelSync   = createEdgeModelSync();
  const contextSync = createDistributedContextSync(contextSyncPolicy);

  let enabled = initialEnabled;
  let bootedAt: number | null = null;

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "federated-ai-network", priority, payload, correlationId }),
    ).catch(() => {});
  }

  function toRoutablePeer(peer: PeerRecord): RoutablePeer {
    return {
      id:               peer.id,
      modelIds:         peer.capabilities.modelIds,
      isReachable:      peer.status === "reachable",
      latencyMs:        peer.latencyMs,
    };
  }

  return {
    discovery,
    trustGraph,
    router,
    modelSync,
    contextSync,
    localPeerId,

    async boot() {
      bootedAt = Date.now();
    },

    async shutdown() {
      // graceful — no sockets to close in this layer
    },

    setEnabled(val) {
      enabled = val;
    },

    isEnabled() {
      return enabled;
    },

    // ── Peers ───────────────────────────────────────────────────────────────

    registerPeer(input) {
      const peer = discovery.register(input);
      emit(FederationEventTypes.PEER_DISCOVERED, {
        peerId: peer.id,
        name:   peer.name,
        address: peer.address,
        port:   peer.port,
        discoveryMethod: peer.discoveryMethod,
      });
      return peer;
    },

    removePeer(peerId) {
      const removed = discovery.remove(peerId);
      if (removed) {
        modelSync.evictPeer(peerId);
        emit(FederationEventTypes.PEER_LOST, { peerId });
      }
      return removed;
    },

    updatePeerHealth(peerId, update) {
      const peer = discovery.updateHealth(peerId, update);
      if (peer) {
        emit(FederationEventTypes.PEER_HEALTH_CHANGED, {
          peerId,
          status:    peer.status,
          latencyMs: peer.latencyMs,
        }, update.status === "unreachable" ? "high" : "normal");
      }
      return peer;
    },

    updatePeerCapabilities(peerId, caps) {
      return discovery.updateCapabilities(peerId, caps);
    },

    getPeer(peerId) {
      return discovery.get(peerId);
    },

    listPeers() {
      return discovery.list();
    },

    listReachablePeers() {
      return discovery.listReachable();
    },

    // ── Trust ────────────────────────────────────────────────────────────────

    setTrust(toPeerId, level, reason) {
      const edge = trustGraph.setTrust(localPeerId, toPeerId, level, reason);
      emit(FederationEventTypes.TRUST_UPDATED, {
        fromPeerId: localPeerId,
        toPeerId,
        level,
        score: edge.score,
      });
      return edge;
    },

    removeTrust(toPeerId) {
      return trustGraph.removeTrust(localPeerId, toPeerId);
    },

    getTrustScore(toPeerId) {
      return trustGraph.getTrustScore(localPeerId, toPeerId);
    },

    listTrustEdges() {
      return trustGraph.listEdges();
    },

    // ── Routing ─────────────────────────────────────────────────────────────

    route(request) {
      if (!enabled && request.strategy !== "local_only") {
        // Federation disabled — override to local_only
        const decision = router.route(
          { ...request, strategy: "local_only" },
          [],
          () => 0,
        );
        emit(FederationEventTypes.ROUTE_SELECTED, {
          requestId: decision.requestId,
          outcome:   decision.outcome,
          selectedPeerId: decision.selectedPeerId,
          federationDisabled: true,
        }, "low", request.correlationId);
        return decision;
      }

      const peers = discovery.list().map(toRoutablePeer);
      const trustFn = (peerId: string) =>
        trustGraph.getTransitiveTrustScore(localPeerId, peerId);

      const decision = router.route(
        { ...request, minTrustLevel: request.minTrustLevel ?? minTrustLevel },
        peers,
        trustFn,
      );

      emit(FederationEventTypes.ROUTE_SELECTED, {
        requestId:     decision.requestId,
        outcome:       decision.outcome,
        selectedPeerId: decision.selectedPeerId,
        reason:        decision.reason,
        candidateCount: decision.candidateCount,
      }, "low", decision.correlationId);

      return decision;
    },

    recordRouteOutcome(peerId, success, latencyMs) {
      router.recordOutcome(peerId, success, latencyMs);
      if (peerId) {
        discovery.updateHealth(peerId, {
          status:    success ? "reachable" : "degraded",
          latencyMs,
          success,
        });
      }
    },

    setLocalAvailable(available) {
      router.setLocalAvailable(available);
    },

    // ── Model sync ───────────────────────────────────────────────────────────

    publishLocalModels(inventory) {
      modelSync.publishLocal(inventory);
    },

    receiveModelInventory(inventory) {
      const entry = modelSync.receiveInventory(inventory);
      discovery.updateCapabilities(inventory.peerId, {
        modelIds: inventory.models.filter((m) => m.status === "loaded").map((m) => m.modelId),
      });
      discovery.touch(inventory.peerId);
      emit(FederationEventTypes.MODEL_SYNC_RECEIVED, {
        peerId:     inventory.peerId,
        modelCount: inventory.models.length,
        loaded:     inventory.models.filter((m) => m.status === "loaded").length,
      }, "low");
    },

    queryModelAvailability(query) {
      return modelSync.queryAvailability(query);
    },

    // ── Context sync ─────────────────────────────────────────────────────────

    buildContextExport(targetPeerId, provider, agentId) {
      const trustScore = trustGraph.getTrustScore(localPeerId, targetPeerId);
      return contextSync.buildExportPacket(localPeerId, targetPeerId, trustScore, provider, agentId);
    },

    receiveContextPacket(packet, writer) {
      const trustScore = trustGraph.getTrustScore(localPeerId, packet.sourcePeerId);
      const result = contextSync.receivePacket(packet, trustScore, writer);
      contextSync.recordSync({
        peerId:     packet.sourcePeerId,
        direction:  "import",
        entryCount: result.importedCount,
        trustScore,
        succeededAt: Date.now(),
      });
      emit(FederationEventTypes.CONTEXT_SYNC_COMPLETED, {
        direction:    "import",
        sourcePeerId: packet.sourcePeerId,
        importedCount: result.importedCount,
        skippedCount:  result.skippedCount,
      });
      return result;
    },

    updateContextSyncPolicy(patch) {
      contextSync.updatePolicy(patch);
    },

    // ── Diagnostics ──────────────────────────────────────────────────────────

    getDiagnostics() {
      const peers = discovery.list();
      return {
        enabled,
        localPeerId,
        localPeerName,
        peerCount:        peers.length,
        reachablePeers:   peers.filter((p) => p.status === "reachable").length,
        trustEdgeCount:   trustGraph.listEdges().length,
        routerStats:      router.getStats(),
        modelSyncStats:   modelSync.getStats(),
        contextSyncStats: contextSync.getStats(),
        bootedAt,
        offlineMode:      !enabled || peers.filter((p) => p.status === "reachable").length === 0,
      };
    },
  };
}
