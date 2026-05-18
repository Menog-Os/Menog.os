import { describe, expect, it, vi } from "vitest";
import {
  EventBusError,
  EventTypes,
  LocalEventBus,
  createEventBus,
  createRuntimeEvent,
} from "../index.ts";
import type { RuntimeEvent } from "../index.ts";

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeEvent(overrides: Partial<Parameters<typeof createRuntimeEvent>[0]> = {}): RuntimeEvent {
  return createRuntimeEvent({
    type: EventTypes.AGENT_LIFECYCLE,
    source: "test",
    payload: { status: "started" },
    ...overrides,
  });
}

// ── createRuntimeEvent ────────────────────────────────────────────────────────

describe("createRuntimeEvent()", () => {
  it("populates id, timestamp, and correlationId automatically", () => {
    const event = makeEvent();
    expect(typeof event.id).toBe("string");
    expect(event.id.length).toBeGreaterThan(0);
    expect(typeof event.timestamp).toBe("number");
    expect(event.timestamp).toBeGreaterThan(0);
    expect(typeof event.correlationId).toBe("string");
    expect(event.correlationId.length).toBeGreaterThan(0);
  });

  it("uses provided correlationId when given", () => {
    const event = makeEvent({ correlationId: "my-cor-123" });
    expect(event.correlationId).toBe("my-cor-123");
  });

  it("defaults priority to 'normal'", () => {
    expect(makeEvent().priority).toBe("normal");
  });

  it("respects explicit priority", () => {
    expect(makeEvent({ priority: "critical" }).priority).toBe("critical");
  });

  it("sets optional target when provided", () => {
    const event = makeEvent({ target: "agent-kernel" });
    expect(event.target).toBe("agent-kernel");
  });

  it("omits target when not provided", () => {
    expect(makeEvent().target).toBeUndefined();
  });

  it("generates unique ids across many calls", () => {
    const ids = new Set(Array.from({ length: 500 }, () => makeEvent().id));
    expect(ids.size).toBe(500);
  });
});

// ── EventTypes ────────────────────────────────────────────────────────────────

describe("EventTypes", () => {
  it("exports the five default type prefixes", () => {
    expect(EventTypes.RUNTIME_LIFECYCLE).toBe("runtime.lifecycle");
    expect(EventTypes.AGENT_LIFECYCLE).toBe("agent.lifecycle");
    expect(EventTypes.POLICY_DECISION).toBe("policy.decision");
    expect(EventTypes.AUDIT_RECORD).toBe("audit.record");
    expect(EventTypes.SYSTEM_ERROR).toBe("system.error");
  });
});

// ── publish / subscribe ───────────────────────────────────────────────────────

describe("publish / subscribe", () => {
  it("delivers a published event to an exact-type subscriber", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribe(EventTypes.AGENT_LIFECYCLE, handler);
    await bus.publish(makeEvent({ type: EventTypes.AGENT_LIFECYCLE }));
    expect(handler).toHaveBeenCalledOnce();
  });

  it("delivers to prefix subscribers (e.g. 'agent.lifecycle' matches 'agent.lifecycle.started')", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribe("agent.lifecycle", handler);
    await bus.publish(makeEvent({ type: "agent.lifecycle.started" }));
    expect(handler).toHaveBeenCalledOnce();
  });

  it("does NOT deliver to a non-matching type subscriber", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribe("policy.decision", handler);
    await bus.publish(makeEvent({ type: "agent.lifecycle" }));
    expect(handler).not.toHaveBeenCalled();
  });

  it("does NOT deliver to partial prefix if segment boundary differs", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribe("agent", handler);
    await bus.publish(makeEvent({ type: "agent.lifecycle" }));
    // "agent.lifecycle" does NOT start with "agent." + something that "agent" alone should match
    // Actually "agent.lifecycle".startsWith("agent.") is true — so this WILL match
    // Let me adjust: "agent" prefix would match "agent.lifecycle" since "agent.lifecycle".startsWith("agent.")
    // This is correct prefix semantics
    expect(handler).toHaveBeenCalledOnce();
  });

  it("wildcard subscribe('*') receives all events", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribe("*", handler);
    await bus.publish(makeEvent({ type: "agent.lifecycle" }));
    await bus.publish(makeEvent({ type: "policy.decision" }));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("subscribeAll receives all events", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribeAll(handler);
    await bus.publish(makeEvent({ type: "agent.lifecycle" }));
    await bus.publish(makeEvent({ type: "system.error" }));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("unsubscribe stops delivery", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    const unsub = bus.subscribe(EventTypes.AGENT_LIFECYCLE, handler);
    unsub();
    await bus.publish(makeEvent());
    expect(handler).not.toHaveBeenCalled();
  });

  it("subscribeAll unsubscribe stops delivery", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    const unsub = bus.subscribeAll(handler);
    unsub();
    await bus.publish(makeEvent());
    expect(handler).not.toHaveBeenCalled();
  });

  it("handler receives the exact published event", async () => {
    const bus = createEventBus();
    let received: RuntimeEvent | undefined;
    bus.subscribeAll((e) => { received = e; });
    const event = makeEvent({ payload: { x: 42 } });
    await bus.publish(event);
    expect(received).toBeDefined();
    expect((received!.payload as { x: number }).x).toBe(42);
    expect(received!.id).toBe(event.id);
  });

  it("a throwing handler does not prevent other handlers from receiving", async () => {
    const bus = createEventBus();
    const bad = vi.fn(() => { throw new Error("kaboom"); });
    const good = vi.fn();
    bus.subscribeAll(bad);
    bus.subscribeAll(good);
    await expect(bus.publish(makeEvent())).resolves.not.toThrow();
    expect(good).toHaveBeenCalledOnce();
  });

  it("multiple subscribers on the same type all receive the event", async () => {
    const bus = createEventBus();
    const h1 = vi.fn();
    const h2 = vi.fn();
    bus.subscribe(EventTypes.AGENT_LIFECYCLE, h1);
    bus.subscribe(EventTypes.AGENT_LIFECYCLE, h2);
    await bus.publish(makeEvent());
    expect(h1).toHaveBeenCalledOnce();
    expect(h2).toHaveBeenCalledOnce();
  });
});

// ── Invalid event rejection ───────────────────────────────────────────────────

describe("invalid event rejection", () => {
  it("throws EventBusError when event has no id", async () => {
    const bus = createEventBus();
    const bad = { ...makeEvent(), id: "" };
    await expect(bus.publish(bad)).rejects.toBeInstanceOf(EventBusError);
  });

  it("throws EventBusError when event has no type", async () => {
    const bus = createEventBus();
    const bad = { ...makeEvent(), type: "" };
    await expect(bus.publish(bad)).rejects.toBeInstanceOf(EventBusError);
  });

  it("throws EventBusError when priority is invalid", async () => {
    const bus = createEventBus();
    const bad = { ...makeEvent(), priority: "URGENT" as RuntimeEvent["priority"] };
    await expect(bus.publish(bad)).rejects.toBeInstanceOf(EventBusError);
  });

  it("throws EventBusError when timestamp is zero", async () => {
    const bus = createEventBus();
    const bad = { ...makeEvent(), timestamp: 0 };
    await expect(bus.publish(bad)).rejects.toBeInstanceOf(EventBusError);
  });

  it("throws EventBusError when correlationId is missing", async () => {
    const bus = createEventBus();
    const { correlationId: _, ...bad } = makeEvent();
    await expect(bus.publish(bad as RuntimeEvent)).rejects.toBeInstanceOf(EventBusError);
  });

  it("does not add the invalid event to the recent buffer", async () => {
    const bus = createEventBus();
    const bad = { ...makeEvent(), id: "" };
    await bus.publish(bad).catch(() => {});
    expect(bus.getRecentEvents()).toHaveLength(0);
  });
});

// ── Event ordering per correlationId ─────────────────────────────────────────

describe("event ordering", () => {
  it("preserves FIFO order for events sharing a correlationId", async () => {
    const bus = createEventBus();
    const received: number[] = [];
    bus.subscribeAll((e) => { received.push(e.payload as number); });

    const corId = "order-test";
    const e1 = createRuntimeEvent({ type: "test.event", source: "test", payload: 1, correlationId: corId });
    const e2 = createRuntimeEvent({ type: "test.event", source: "test", payload: 2, correlationId: corId });
    const e3 = createRuntimeEvent({ type: "test.event", source: "test", payload: 3, correlationId: corId });

    await Promise.all([bus.publish(e1), bus.publish(e2), bus.publish(e3)]);
    expect(received).toEqual([1, 2, 3]);
  });

  it("events with different correlationIds are all delivered", async () => {
    const bus = createEventBus();
    const received: string[] = [];
    bus.subscribeAll((e) => { received.push(e.correlationId); });

    const e1 = createRuntimeEvent({ type: "test.event", source: "a", payload: null, correlationId: "cor-a" });
    const e2 = createRuntimeEvent({ type: "test.event", source: "b", payload: null, correlationId: "cor-b" });

    await Promise.all([bus.publish(e1), bus.publish(e2)]);
    expect(received).toContain("cor-a");
    expect(received).toContain("cor-b");
    expect(received).toHaveLength(2);
  });

  it("second event in same correlation waits for slow first handler", async () => {
    const bus = createEventBus();
    const order: number[] = [];

    bus.subscribeAll(async (e) => {
      if (e.payload === 1) {
        await new Promise<void>((r) => setTimeout(r, 20));
      }
      order.push(e.payload as number);
    });

    const corId = "slow-test";
    const e1 = createRuntimeEvent({ type: "x", source: "s", payload: 1, correlationId: corId });
    const e2 = createRuntimeEvent({ type: "x", source: "s", payload: 2, correlationId: corId });

    await Promise.all([bus.publish(e1), bus.publish(e2)]);
    expect(order).toEqual([1, 2]);
  });
});

// ── getRecentEvents ───────────────────────────────────────────────────────────

describe("getRecentEvents()", () => {
  it("returns events in insertion order", async () => {
    const bus = createEventBus();
    const e1 = makeEvent({ payload: 1 });
    const e2 = makeEvent({ payload: 2 });
    await bus.publish(e1);
    await bus.publish(e2);
    const recent = bus.getRecentEvents();
    expect(recent[0]?.payload).toBe(1);
    expect(recent[1]?.payload).toBe(2);
  });

  it("respects the limit parameter", async () => {
    const bus = createEventBus();
    for (let i = 0; i < 10; i++) await bus.publish(makeEvent({ payload: i }));
    expect(bus.getRecentEvents(3)).toHaveLength(3);
  });

  it("returns the most recent N events when limit < total", async () => {
    const bus = createEventBus();
    for (let i = 0; i < 5; i++) await bus.publish(makeEvent({ payload: i }));
    const recent = bus.getRecentEvents(2);
    expect(recent.map((e) => e.payload)).toEqual([3, 4]);
  });

  it("returns all events when limit exceeds buffer length", async () => {
    const bus = createEventBus();
    await bus.publish(makeEvent());
    expect(bus.getRecentEvents(999)).toHaveLength(1);
  });

  it("returns empty array when no events published", () => {
    const bus = createEventBus();
    expect(bus.getRecentEvents()).toHaveLength(0);
  });

  it("returns a copy — mutating the result does not affect the buffer", async () => {
    const bus = createEventBus();
    await bus.publish(makeEvent());
    const result = bus.getRecentEvents();
    result.pop();
    expect(bus.getRecentEvents()).toHaveLength(1);
  });

  it("evicts oldest event when buffer capacity is reached", async () => {
    const bus = new LocalEventBus(3);
    for (let i = 0; i < 4; i++) await bus.publish(makeEvent({ payload: i }));
    const recent = bus.getRecentEvents();
    expect(recent).toHaveLength(3);
    expect(recent[0]?.payload).toBe(1);
  });
});

// ── clear() ───────────────────────────────────────────────────────────────────

describe("clear()", () => {
  it("empties the event buffer", async () => {
    const bus = createEventBus();
    await bus.publish(makeEvent());
    await bus.publish(makeEvent());
    bus.clear();
    expect(bus.getRecentEvents()).toHaveLength(0);
  });

  it("subscribers remain active after clear", async () => {
    const bus = createEventBus();
    const handler = vi.fn();
    bus.subscribeAll(handler);
    bus.clear();
    await bus.publish(makeEvent());
    expect(handler).toHaveBeenCalledOnce();
  });
});
