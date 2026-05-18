// Peer discovery and registry for the federated AI network.
// Discovery methods: "manual" (explicit IP/port registration), "mdns" (future),
// "broadcast" (future). The transport layer is injected so the registry stays
// transport-agnostic — only the coordination logic lives here.

import { createId } from "@menog-os/shared-types";

// ── Types ─────────────────────────────────────────────────────────────────────

export type DiscoveryMethod = "manual" | "mdns" | "broadcast";
export type PeerStatus = "reachable" | "unreachable" | "degraded" | "unknown";

export interface PeerCapabilities {
  readonly modelIds: readonly string[];          // e.g. ["bonsai-4b", "bonsai-1b7"]
  readonly backends: readonly string[];          // e.g. ["gguf", "mlx"]
  readonly hasContextMemory: boolean;
  readonly hasComplianceEngine: boolean;
  readonly maxConcurrentRequests: number;
  readonly supportsContextSync: boolean;
}

export interface PeerRecord {
  readonly id: string;
  readonly name: string;
  readonly address: string;       // IPv4 or hostname — always LAN, never public
  readonly port: number;
  readonly runtimeVersion: string;
  readonly capabilities: PeerCapabilities;
  readonly discoveryMethod: DiscoveryMethod;
  readonly discoveredAt: number;
  readonly lastSeenAt: number;
  readonly status: PeerStatus;
  readonly latencyMs: number | null;
  readonly successCount: number;
  readonly failureCount: number;
}

export interface PeerRegistrationInput {
  readonly name: string;
  readonly address: string;
  readonly port: number;
  readonly runtimeVersion?: string;
  readonly capabilities?: Partial<PeerCapabilities>;
  readonly discoveryMethod?: DiscoveryMethod;
}

export interface PeerHealthUpdate {
  readonly status: PeerStatus;
  readonly latencyMs?: number;
  readonly success?: boolean;
}

export interface PeerDiscoveryStats {
  readonly totalPeers: number;
  readonly reachable: number;
  readonly unreachable: number;
  readonly byDiscoveryMethod: Record<DiscoveryMethod, number>;
}

export interface RuntimePeerDiscoveryApi {
  /** Register a peer manually. Returns the generated peer id. */
  register(input: PeerRegistrationInput): PeerRecord;

  /** Remove a peer from the registry. */
  remove(peerId: string): boolean;

  /** Update health/reachability for a peer. */
  updateHealth(peerId: string, update: PeerHealthUpdate): PeerRecord | null;

  /** Update a peer's model capabilities (received via heartbeat). */
  updateCapabilities(peerId: string, capabilities: Partial<PeerCapabilities>): PeerRecord | null;

  /** Mark a peer as seen right now (heartbeat). */
  touch(peerId: string): void;

  get(peerId: string): PeerRecord | null;
  list(): readonly PeerRecord[];
  listReachable(): readonly PeerRecord[];
  getStats(): PeerDiscoveryStats;
}

// ── Defaults ──────────────────────────────────────────────────────────────────

const DEFAULT_CAPABILITIES: PeerCapabilities = {
  modelIds: [],
  backends: [],
  hasContextMemory: false,
  hasComplianceEngine: false,
  maxConcurrentRequests: 2,
  supportsContextSync: false,
};

// ── Factory ───────────────────────────────────────────────────────────────────

export function createRuntimePeerDiscovery(): RuntimePeerDiscoveryApi {
  const peers = new Map<string, PeerRecord>();

  function mutate(id: string, patch: Partial<Omit<PeerRecord, "id">>): PeerRecord | null {
    const existing = peers.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    peers.set(id, updated);
    return updated;
  }

  return {
    register(input) {
      const id = createId("peer");
      const now = Date.now();
      const record: PeerRecord = {
        id,
        name: input.name,
        address: input.address,
        port: input.port,
        runtimeVersion: input.runtimeVersion ?? "unknown",
        capabilities: { ...DEFAULT_CAPABILITIES, ...input.capabilities },
        discoveryMethod: input.discoveryMethod ?? "manual",
        discoveredAt: now,
        lastSeenAt: now,
        status: "unknown",
        latencyMs: null,
        successCount: 0,
        failureCount: 0,
      };
      peers.set(id, record);
      return record;
    },

    remove(peerId) {
      return peers.delete(peerId);
    },

    updateHealth(peerId, update) {
      const existing = peers.get(peerId);
      if (!existing) return null;
      const patch: Partial<PeerRecord> = {
        status: update.status,
        lastSeenAt: update.status === "reachable" ? Date.now() : existing.lastSeenAt,
      };
      if (update.latencyMs !== undefined) patch.latencyMs = update.latencyMs;
      if (update.success === true)  patch.successCount = existing.successCount + 1;
      if (update.success === false) patch.failureCount = existing.failureCount + 1;
      return mutate(peerId, patch);
    },

    updateCapabilities(peerId, capabilities) {
      const existing = peers.get(peerId);
      if (!existing) return null;
      return mutate(peerId, {
        capabilities: { ...existing.capabilities, ...capabilities },
        lastSeenAt: Date.now(),
      });
    },

    touch(peerId) {
      mutate(peerId, { lastSeenAt: Date.now() });
    },

    get(peerId) {
      return peers.get(peerId) ?? null;
    },

    list() {
      return Array.from(peers.values());
    },

    listReachable() {
      return Array.from(peers.values()).filter((p) => p.status === "reachable");
    },

    getStats() {
      const all = Array.from(peers.values());
      const byMethod: Record<DiscoveryMethod, number> = { manual: 0, mdns: 0, broadcast: 0 };
      for (const p of all) byMethod[p.discoveryMethod]++;
      return {
        totalPeers: all.length,
        reachable:  all.filter((p) => p.status === "reachable").length,
        unreachable: all.filter((p) => p.status === "unreachable").length,
        byDiscoveryMethod: byMethod,
      };
    },
  };
}
