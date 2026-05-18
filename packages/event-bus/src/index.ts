import { RuntimeEventSchema, createId, createCorrelationId, now } from "@menog-os/shared-types";
import type { RuntimeEvent } from "@menog-os/shared-types";

export type { RuntimeEvent };
export type EventHandler = (event: RuntimeEvent) => void | Promise<void>;
export type Unsubscribe = () => void;

// ── Default event type prefixes ───────────────────────────────────────────────
// Event Bus is local-only in Phase 1.
// Future persistence is delegated to local-store.

export const EventTypes = {
  RUNTIME_LIFECYCLE: "runtime.lifecycle",
  AGENT_LIFECYCLE: "agent.lifecycle",
  POLICY_DECISION: "policy.decision",
  AUDIT_RECORD: "audit.record",
  SYSTEM_ERROR: "system.error",
} as const;

export type EventType = (typeof EventTypes)[keyof typeof EventTypes];

// ── Error ─────────────────────────────────────────────────────────────────────

export class EventBusError extends Error {
  readonly code: EventBusErrorCode;

  constructor(code: EventBusErrorCode, message: string) {
    super(message);
    this.name = "EventBusError";
    this.code = code;
  }
}

export const EventBusErrorCode = {
  INVALID_EVENT: "INVALID_EVENT",
} as const;

export type EventBusErrorCode = (typeof EventBusErrorCode)[keyof typeof EventBusErrorCode];

// ── createRuntimeEvent helper ─────────────────────────────────────────────────

export interface CreateEventInput {
  type: string;
  source: string;
  payload: unknown;
  priority?: RuntimeEvent["priority"];
  target?: string;
  correlationId?: string;
}

export function createRuntimeEvent(input: CreateEventInput): RuntimeEvent {
  return {
    id: createId("evt"),
    type: input.type,
    timestamp: now(),
    source: input.source,
    target: input.target,
    priority: input.priority ?? "normal",
    correlationId: input.correlationId ?? createCorrelationId(),
    payload: input.payload,
  };
}

// ── EventBusApi interface ─────────────────────────────────────────────────────

export interface EventBusApi {
  publish(event: RuntimeEvent): Promise<void>;
  subscribe(type: string, handler: EventHandler): Unsubscribe;
  subscribeAll(handler: EventHandler): Unsubscribe;
  getRecentEvents(limit?: number): RuntimeEvent[];
  clear(): void;
}

// ── LocalEventBus ─────────────────────────────────────────────────────────────

export class LocalEventBus implements EventBusApi {
  private readonly bufferCap: number;
  private readonly buffer: RuntimeEvent[] = [];

  // type-pattern → handlers
  private readonly typeSubs = new Map<string, Set<EventHandler>>();
  // handlers subscribed to all events
  private readonly allSubs = new Set<EventHandler>();
  // per-correlationId delivery chain (FIFO ordering guarantee)
  private readonly correlationChains = new Map<string, Promise<void>>();

  constructor(bufferCap = 1000) {
    this.bufferCap = bufferCap;
  }

  async publish(event: RuntimeEvent): Promise<void> {
    const parsed = RuntimeEventSchema.safeParse(event);
    if (!parsed.success) {
      throw new EventBusError(
        "INVALID_EVENT",
        `Malformed event: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
    const validated = parsed.data;

    this.buffer.push(validated);
    if (this.buffer.length > this.bufferCap) this.buffer.shift();

    // Chain by correlationId so same-correlation events deliver in FIFO order.
    const corId = validated.correlationId;
    const prev = this.correlationChains.get(corId) ?? Promise.resolve();
    const delivery = prev.then(() => this.deliver(validated));

    // Clean up chain entry after it resolves to prevent unbounded growth.
    const chained = delivery.finally(() => {
      if (this.correlationChains.get(corId) === chained) {
        this.correlationChains.delete(corId);
      }
    });
    this.correlationChains.set(corId, chained);

    return delivery;
  }

  private async deliver(event: RuntimeEvent): Promise<void> {
    for (const [pattern, handlers] of this.typeSubs) {
      if (this.matchesType(pattern, event.type)) {
        for (const handler of handlers) {
          try {
            await handler(event);
          } catch {
            // Handler errors are isolated — one bad handler must not block others.
          }
        }
      }
    }
    for (const handler of this.allSubs) {
      try {
        await handler(event);
      } catch {
        // same isolation
      }
    }
  }

  // Matching rules:
  // - "*" matches everything
  // - exact match: pattern === type
  // - prefix match: type starts with pattern + "." (e.g. "agent.lifecycle" matches "agent.lifecycle.started")
  private matchesType(pattern: string, type: string): boolean {
    if (pattern === "*") return true;
    if (pattern === type) return true;
    return type.startsWith(`${pattern}.`);
  }

  subscribe(type: string, handler: EventHandler): Unsubscribe {
    let handlers = this.typeSubs.get(type);
    if (!handlers) {
      handlers = new Set();
      this.typeSubs.set(type, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers!.delete(handler);
      if (handlers!.size === 0) this.typeSubs.delete(type);
    };
  }

  subscribeAll(handler: EventHandler): Unsubscribe {
    this.allSubs.add(handler);
    return () => this.allSubs.delete(handler);
  }

  getRecentEvents(limit = 100): RuntimeEvent[] {
    const cap = Math.max(0, limit);
    if (cap >= this.buffer.length) return [...this.buffer];
    return this.buffer.slice(-cap);
  }

  clear(): void {
    this.buffer.length = 0;
    this.correlationChains.clear();
  }
}

export function createEventBus(bufferCap?: number): LocalEventBus {
  return new LocalEventBus(bufferCap);
}
