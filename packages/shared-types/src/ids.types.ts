// Branded nominal ID types — prevent accidental cross-type assignment at compile time.

export type AgentId = string & { readonly __brand: "AgentId" };
export type CapabilityId = string & { readonly __brand: "CapabilityId" };
export type EventId = string & { readonly __brand: "EventId" };
export type PolicyId = string & { readonly __brand: "PolicyId" };

/** Cast a plain string to a branded AgentId. Only call at validated boundaries. */
export function agentId(raw: string): AgentId {
  return raw as AgentId;
}

export function capabilityId(raw: string): CapabilityId {
  return raw as CapabilityId;
}

export function eventId(raw: string): EventId {
  return raw as EventId;
}

export function policyId(raw: string): PolicyId {
  return raw as PolicyId;
}
