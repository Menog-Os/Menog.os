// Distributed context synchronisation between trusted federation peers.
// Trust-gated: entries are only shared with peers meeting the minimum trust threshold.
// Privacy: raw text is shared only with trusted peers; untrusted peers see nothing.
// The actual transport (HTTP/socket) is left to the caller — this layer is the
// serialisation, policy enforcement, and merge logic.

import { createId } from "@menog-os/shared-types";
import type { TrustLevel } from "../trust-aware-routing/index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export type MemoryType = "agent" | "short_term" | "long_term" | "skill";

export interface ContextSyncPolicy {
  readonly minTrustLevelForExport: TrustLevel;
  readonly minTrustLevelForImport: TrustLevel;
  readonly exportableMemoryTypes: readonly MemoryType[];
  readonly importableMemoryTypes: readonly MemoryType[];
  /** Max entries exported per sync cycle per peer. */
  readonly maxExportBatchSize: number;
  /** Max age of entries to export in milliseconds. */
  readonly maxEntryAgeMs: number;
}

export interface SyncableContextEntry {
  readonly id: string;
  readonly agentId: string;
  readonly memoryType: MemoryType;
  readonly text: string;
  readonly tags: readonly string[];
  readonly tokenCount: number;
  readonly createdAt: number;
  readonly lastAccessedAt: number;
  readonly accessCount: number;
  readonly sessionId: string | null;
  readonly skillId: string | null;
}

export interface ContextSyncPacket {
  readonly packetId: string;
  readonly sourcePeerId: string;
  readonly targetPeerId: string;
  readonly entries: readonly SyncableContextEntry[];
  readonly exportedAt: number;
  readonly entryCount: number;
}

export interface SyncImportResult {
  readonly packetId: string;
  readonly sourcePeerId: string;
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly reason: string;
  readonly importedAt: number;
}

export interface ContextSyncRecord {
  readonly id: string;
  readonly peerId: string;
  readonly direction: "export" | "import";
  readonly entryCount: number;
  readonly trustScore: number;
  readonly succeededAt: number;
}

export interface DistributedContextSyncStats {
  readonly totalExports: number;
  readonly totalImports: number;
  readonly totalEntriesExported: number;
  readonly totalEntriesImported: number;
  readonly activePeerSyncs: number;
}

// Injected abstraction for reading local context entries
export interface LocalContextProvider {
  listEntries(agentId?: string, memoryType?: MemoryType): SyncableContextEntry[];
}

// Injected abstraction for writing imported entries to local store
export interface LocalContextWriter {
  writeEntry(entry: SyncableContextEntry & { sourcePeerId: string }): void;
}

export interface DistributedContextSyncApi {
  /** Build an export packet for a peer, enforcing policy + trust. */
  buildExportPacket(
    localPeerId: string,
    targetPeerId: string,
    trustScore: number,
    provider: LocalContextProvider,
    agentId?: string,
  ): ContextSyncPacket | null;

  /** Process an incoming sync packet from a peer. */
  receivePacket(
    packet: ContextSyncPacket,
    trustScore: number,
    writer: LocalContextWriter,
  ): SyncImportResult;

  /** Record a completed sync (for stats/history). */
  recordSync(record: Omit<ContextSyncRecord, "id">): void;

  getPolicy(): ContextSyncPolicy;
  updatePolicy(patch: Partial<ContextSyncPolicy>): void;
  getHistory(): readonly ContextSyncRecord[];
  getStats(): DistributedContextSyncStats;
}

// ── Defaults ──────────────────────────────────────────────────────────────────

const TRUST_SCORES: Record<TrustLevel, number> = {
  none: 0, low: 0.25, medium: 0.50, high: 0.75, full: 1.00,
};

const DEFAULT_POLICY: ContextSyncPolicy = {
  minTrustLevelForExport:   "medium",
  minTrustLevelForImport:   "medium",
  exportableMemoryTypes:    ["long_term", "skill"],
  importableMemoryTypes:    ["long_term", "skill"],
  maxExportBatchSize:       50,
  maxEntryAgeMs:            7 * 24 * 60 * 60 * 1000, // 7 days
};

// ── Factory ───────────────────────────────────────────────────────────────────

export function createDistributedContextSync(
  initialPolicy?: Partial<ContextSyncPolicy>,
): DistributedContextSyncApi {
  let policy: ContextSyncPolicy = { ...DEFAULT_POLICY, ...initialPolicy };
  const history: ContextSyncRecord[] = [];

  let totalExports = 0;
  let totalImports = 0;
  let totalEntriesExported = 0;
  let totalEntriesImported = 0;
  const activePeerIds = new Set<string>();

  function minScore(level: TrustLevel): number {
    return TRUST_SCORES[level];
  }

  return {
    buildExportPacket(localPeerId, targetPeerId, trustScore, provider, agentId) {
      const exportMin = minScore(policy.minTrustLevelForExport);
      if (trustScore < exportMin) return null; // trust insufficient

      const now = Date.now();
      const cutoff = now - policy.maxEntryAgeMs;

      const candidates = provider
        .listEntries(agentId)
        .filter((e) =>
          policy.exportableMemoryTypes.includes(e.memoryType) &&
          e.createdAt >= cutoff,
        )
        .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
        .slice(0, policy.maxExportBatchSize);

      totalExports++;
      totalEntriesExported += candidates.length;
      activePeerIds.add(targetPeerId);

      return {
        packetId:    createId("pkt"),
        sourcePeerId: localPeerId,
        targetPeerId,
        entries:     candidates,
        exportedAt:  now,
        entryCount:  candidates.length,
      };
    },

    receivePacket(packet, trustScore, writer) {
      const importMin = minScore(policy.minTrustLevelForImport);

      if (trustScore < importMin) {
        return {
          packetId:     packet.packetId,
          sourcePeerId: packet.sourcePeerId,
          importedCount: 0,
          skippedCount:  packet.entryCount,
          reason:        `Trust score ${trustScore.toFixed(2)} below threshold ${importMin.toFixed(2)}`,
          importedAt:    Date.now(),
        };
      }

      let imported = 0;
      let skipped = 0;

      for (const entry of packet.entries) {
        if (!policy.importableMemoryTypes.includes(entry.memoryType)) {
          skipped++;
          continue;
        }
        writer.writeEntry({ ...entry, sourcePeerId: packet.sourcePeerId });
        imported++;
      }

      totalImports++;
      totalEntriesImported += imported;
      activePeerIds.add(packet.sourcePeerId);

      return {
        packetId:     packet.packetId,
        sourcePeerId: packet.sourcePeerId,
        importedCount: imported,
        skippedCount:  skipped,
        reason:        `Imported ${imported} entries from peer ${packet.sourcePeerId}`,
        importedAt:    Date.now(),
      };
    },

    recordSync(record) {
      history.push({ id: createId("csr"), ...record });
    },

    getPolicy() {
      return policy;
    },

    updatePolicy(patch) {
      policy = { ...policy, ...patch };
    },

    getHistory() {
      return history.slice().reverse(); // newest first
    },

    getStats() {
      return {
        totalExports,
        totalImports,
        totalEntriesExported,
        totalEntriesImported,
        activePeerSyncs: activePeerIds.size,
      };
    },
  };
}
