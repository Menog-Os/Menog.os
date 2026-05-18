import type { RuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { AgentRecord } from "@menog-os/agent-kernel";

export type { AgentRecord };

// AuditRecord is defined locally because it extends the shared-types schema
// with chain-linking fields (previousHash, schemaVersion) specific to this store.
export interface AuditRecord {
  readonly id: string;
  readonly timestamp: number;
  readonly actor: string;
  readonly action: string;
  readonly resource: string;
  readonly decision: string;
  readonly reason: string;
  readonly correlationId: string | null;
  readonly payloadHash: string;
  readonly previousHash: string;
  readonly schemaVersion: number;
}

export type TableName = "runtime_events" | "audit_records" | "policy_decisions" | "agent_snapshots";
export type AuditDecision = "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL" | "INFO";

export interface StoreFilter {
  actor?: string;
  agentId?: string;
  verdict?: string;
  since?: number;
  until?: number;
  limit?: number;
  cursor?: string;
  order?: "ASC" | "DESC";
}

export interface QueryResult<T> {
  readonly records: readonly T[];
  readonly cursor: string | null;
}

export type ChainVerifyResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly brokenAt: string };

export interface AuditEntryInput {
  actor: string;
  action: string;
  resource: string;
  decision: AuditDecision;
  reason: string;
  correlationId?: string;
  sourcePayload?: unknown;
}

export class LocalStoreError extends Error {
  readonly code: LocalStoreErrorCode;

  constructor(code: LocalStoreErrorCode, message: string) {
    super(message);
    this.name = "LocalStoreError";
    this.code = code;
  }
}

export const LocalStoreErrorCode = {
  MIGRATION_FAILED: "MIGRATION_FAILED",
  WRITE_FAILED: "WRITE_FAILED",
  READ_FAILED: "READ_FAILED",
  ENCRYPTION_FAILED: "ENCRYPTION_FAILED",
  STORE_NOT_RUNNING: "STORE_NOT_RUNNING",
} as const;

export type LocalStoreErrorCode = (typeof LocalStoreErrorCode)[keyof typeof LocalStoreErrorCode];

export class AuditLogError extends Error {
  readonly code: AuditLogErrorCode;

  constructor(code: AuditLogErrorCode, message: string) {
    super(message);
    this.name = "AuditLogError";
    this.code = code;
  }
}

export const AuditLogErrorCode = {
  DUPLICATE_RECORD: "DUPLICATE_RECORD",
  CHAIN_WRITE_FAILED: "CHAIN_WRITE_FAILED",
  LOG_NOT_RUNNING: "LOG_NOT_RUNNING",
} as const;

export type AuditLogErrorCode = (typeof AuditLogErrorCode)[keyof typeof AuditLogErrorCode];

// ── LocalStoreApi ──────────────────────────────────────────────────────────────

export interface LocalStoreApi {
  readonly name: "local-store";
  readonly critical: false;
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  persistEvent(event: RuntimeEvent): Promise<void>;
  persistAgentSnapshot(record: AgentRecord): Promise<void>;
  query<T>(table: TableName, filter: StoreFilter): Promise<QueryResult<T>>;
  getLatestAgentSnapshot(agentId: string): Promise<AgentRecord | null>;
  getAllLatestSnapshots(): Promise<readonly AgentRecord[]>;
  getSchemaVersion(): Promise<number>;
}

// ── AuditLogApi ───────────────────────────────────────────────────────────────

export interface AuditLogApi {
  readonly name: "audit-log";
  readonly critical: true;
  boot(): Promise<void>;
  shutdown(): Promise<void>;
  append(entry: AuditEntryInput): Promise<AuditRecord>;
  query(filter: StoreFilter): Promise<QueryResult<AuditRecord>>;
  getById(id: string): Promise<AuditRecord | null>;
  verifyChain(): Promise<ChainVerifyResult>;
}

// ── In-memory implementations (Phase 1.1 stubs) ───────────────────────────────

export interface LocalStoreOptions {
  bus: EventBusApi;
}

export function createLocalStore(options: LocalStoreOptions): LocalStoreApi {
  const { bus } = options;
  let running = false;
  const events: RuntimeEvent[] = [];
  const snapshots = new Map<string, AgentRecord>();

  return {
    name: "local-store",
    critical: false,

    async boot() {
      running = true;
    },

    async shutdown() {
      running = false;
    },

    async persistEvent(event: RuntimeEvent) {
      if (!running) throw new LocalStoreError("STORE_NOT_RUNNING", "Store is not running");
      events.push(event);
    },

    async persistAgentSnapshot(record: AgentRecord) {
      if (!running) throw new LocalStoreError("STORE_NOT_RUNNING", "Store is not running");
      snapshots.set(String(record.id), record);
    },

    async query<T>(_table: TableName, filter: StoreFilter): Promise<QueryResult<T>> {
      const limit = filter.limit ?? 100;
      return { records: (events.slice(0, limit) as unknown as T[]), cursor: null };
    },

    async getLatestAgentSnapshot(agentId: string): Promise<AgentRecord | null> {
      return snapshots.get(agentId) ?? null;
    },

    async getAllLatestSnapshots(): Promise<readonly AgentRecord[]> {
      return [...snapshots.values()];
    },

    async getSchemaVersion(): Promise<number> {
      return 1;
    },
  };

  // suppress unused warning — bus will be used by the persistence adapter in Phase 1.2
  void bus;
}

// ── Audit log ─────────────────────────────────────────────────────────────────

export interface AuditLogOptions {
  store: LocalStoreApi;
  bus: EventBusApi;
  secret: string;
}

export function createAuditLog(options: AuditLogOptions): AuditLogApi {
  const { store } = options;
  let running = false;
  const records: AuditRecord[] = [];

  function computeHash(input: string): string {
    // Phase 1.1 stub: real HMAC-SHA256 wired in Phase 1.2
    return `hash:${Buffer.from(input).toString("base64").slice(0, 16)}`;
  }

  return {
    name: "audit-log",
    critical: true,

    async boot() {
      await store.boot();
      running = true;
    },

    async shutdown() {
      running = false;
    },

    async append(entry: AuditEntryInput): Promise<AuditRecord> {
      if (!running) throw new AuditLogError("LOG_NOT_RUNNING", "Audit log is not running");

      const previous = records[records.length - 1];
      const previousHash = previous
        ? computeHash(JSON.stringify(previous))
        : computeHash("genesis");

      const payloadHash = computeHash(JSON.stringify(entry.sourcePayload ?? null));

      const record: AuditRecord = Object.freeze({
        id: `aud-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        timestamp: Date.now(),
        actor: entry.actor,
        action: entry.action,
        resource: entry.resource,
        decision: entry.decision,
        reason: entry.reason,
        correlationId: entry.correlationId ?? null,
        payloadHash,
        previousHash,
        schemaVersion: 1,
      });

      records.push(record);
      return record;
    },

    async query(filter: StoreFilter): Promise<QueryResult<AuditRecord>> {
      const limit = filter.limit ?? 100;
      let filtered = [...records];
      if (filter.actor) filtered = filtered.filter((r) => r.actor === filter.actor);
      if (filter.since) filtered = filtered.filter((r) => r.timestamp >= (filter.since ?? 0));
      if (filter.until) filtered = filtered.filter((r) => r.timestamp <= (filter.until ?? Infinity));
      return { records: filtered.slice(0, limit), cursor: null };
    },

    async getById(id: string): Promise<AuditRecord | null> {
      return records.find((r) => r.id === id) ?? null;
    },

    async verifyChain(): Promise<ChainVerifyResult> {
      for (let i = 1; i < records.length; i++) {
        const current = records[i];
        const previous = records[i - 1];
        if (!previous || !current) continue;
        const expected = computeHash(JSON.stringify(previous));
        if (current.previousHash !== expected) {
          return { valid: false, brokenAt: current.id };
        }
      }
      return { valid: true };
    },
  };
}
