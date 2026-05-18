// Model metadata sync between federated peers.
// Syncs model manifests and health snapshots — never model weights.
// Each peer publishes its inventory; others can request or subscribe.

import { createId } from "@menog-os/shared-types";

// ── Types ─────────────────────────────────────────────────────────────────────

export type ModelSyncStatus = "loaded" | "unloaded" | "loading" | "failed" | "unknown";

export interface PeerModelEntry {
  readonly modelId: string;
  readonly backend: string;
  readonly status: ModelSyncStatus;
  readonly memoryMb: number | null;
  readonly inferenceCount: number;
  readonly lastInferenceAt: number | null;
  readonly contextLimit: number | null;
  readonly quantization: string | null;
}

export interface PeerModelInventory {
  readonly peerId: string;
  readonly peerName: string;
  readonly publishedAt: number;
  readonly runtimeVersion: string;
  readonly models: readonly PeerModelEntry[];
}

export interface ModelSyncEntry {
  readonly id: string;
  readonly inventory: PeerModelInventory;
  readonly receivedAt: number;
  readonly staleAfterMs: number;
}

export interface ModelAvailabilityQuery {
  readonly modelId: string;
  readonly backend?: string;
  readonly requireStatus?: ModelSyncStatus;
}

export interface ModelAvailabilityResult {
  readonly peerId: string;
  readonly peerName: string;
  readonly modelId: string;
  readonly backend: string;
  readonly status: ModelSyncStatus;
  readonly receivedAt: number;
  readonly isStale: boolean;
}

export interface EdgeModelSyncStats {
  readonly knownPeers: number;
  readonly totalModelsTracked: number;
  readonly loadedAcrossNetwork: number;
  readonly staleInventories: number;
}

export interface EdgeModelSyncApi {
  /** Publish this node's own model inventory to the sync layer. */
  publishLocal(inventory: Omit<PeerModelInventory, "publishedAt">): void;

  /** Receive and store a remote peer's inventory (called when a sync message arrives). */
  receiveInventory(inventory: PeerModelInventory, staleAfterMs?: number): ModelSyncEntry;

  /** Remove a peer's inventory (peer disconnected). */
  evictPeer(peerId: string): boolean;

  /** Query which peers have a model matching the given criteria. */
  queryAvailability(query: ModelAvailabilityQuery): ModelAvailabilityResult[];

  /** Full model inventory across all known peers (including local). */
  getNetworkInventory(): ModelSyncEntry[];

  /** Peer-level snapshot of what a specific peer has. */
  getPeerInventory(peerId: string): ModelSyncEntry | null;

  getStats(): EdgeModelSyncStats;
}

// ── Factory ───────────────────────────────────────────────────────────────────

const DEFAULT_STALE_MS = 5 * 60 * 1000; // 5 minutes

export function createEdgeModelSync(): EdgeModelSyncApi {
  const inventories = new Map<string, ModelSyncEntry>();
  const LOCAL_PEER_ID = "__local__";

  function isStale(entry: ModelSyncEntry): boolean {
    return Date.now() - entry.receivedAt > entry.staleAfterMs;
  }

  return {
    publishLocal(inventory) {
      const entry: ModelSyncEntry = {
        id: createId("msi"),
        inventory: { ...inventory, publishedAt: Date.now() },
        receivedAt: Date.now(),
        staleAfterMs: DEFAULT_STALE_MS,
      };
      inventories.set(LOCAL_PEER_ID, entry);
    },

    receiveInventory(inventory, staleAfterMs = DEFAULT_STALE_MS) {
      const entry: ModelSyncEntry = {
        id: createId("msi"),
        inventory,
        receivedAt: Date.now(),
        staleAfterMs,
      };
      inventories.set(inventory.peerId, entry);
      return entry;
    },

    evictPeer(peerId) {
      return inventories.delete(peerId);
    },

    queryAvailability(query) {
      const results: ModelAvailabilityResult[] = [];
      for (const entry of inventories.values()) {
        if (entry.inventory.peerId === LOCAL_PEER_ID) continue; // skip self
        for (const m of entry.inventory.models) {
          if (m.modelId !== query.modelId) continue;
          if (query.backend && m.backend !== query.backend) continue;
          if (query.requireStatus && m.status !== query.requireStatus) continue;
          results.push({
            peerId:    entry.inventory.peerId,
            peerName:  entry.inventory.peerName,
            modelId:   m.modelId,
            backend:   m.backend,
            status:    m.status,
            receivedAt: entry.receivedAt,
            isStale:   isStale(entry),
          });
        }
      }
      return results;
    },

    getNetworkInventory() {
      return Array.from(inventories.values());
    },

    getPeerInventory(peerId) {
      return inventories.get(peerId) ?? null;
    },

    getStats() {
      const all = Array.from(inventories.values());
      let totalModels = 0;
      let loaded = 0;
      let stale = 0;
      for (const e of all) {
        totalModels += e.inventory.models.length;
        loaded += e.inventory.models.filter((m) => m.status === "loaded").length;
        if (isStale(e)) stale++;
      }
      return {
        knownPeers: all.length,
        totalModelsTracked: totalModels,
        loadedAcrossNetwork: loaded,
        staleInventories: stale,
      };
    },
  };
}
