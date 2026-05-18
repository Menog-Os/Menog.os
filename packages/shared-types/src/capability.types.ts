import type { AgentId, CapabilityId } from "./ids.types.ts";
import type { RiskLevelName } from "./policy.types.ts";

/**
 * A named capability that agents declare and policy rules evaluate.
 * Examples: "fs.read", "net.outbound", "process.spawn"
 */
export interface Capability {
  readonly id: CapabilityId;
  readonly name: string; // e.g. "fs.read"
  readonly description: string;
  readonly riskLevel: RiskLevelName;
}

/**
 * A cryptographically signed, time-bounded capability grant issued by agent-kernel.
 * Verified by policy-engine on every action — never cached or skipped.
 */
export interface CapabilityToken {
  readonly id: string;
  readonly agentId: AgentId;
  readonly capability: string; // e.g. "fs.read"
  readonly resource: string; // glob or URI
  readonly grantedAt: number; // Unix ms
  readonly expiresAt: number; // Unix ms
  readonly signature: string; // HMAC-SHA256 of canonical token fields
}
