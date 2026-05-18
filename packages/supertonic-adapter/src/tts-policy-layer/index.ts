// PRIVACY RULE: text content must never appear in policy decisions, event payloads, or logs.
// Only textHash + textLength are permitted in any observable surface.

import type { PolicyEngineApi, EvaluationRequest } from "@menog-os/policy-engine";

// ── Privacy-safe text fingerprint ─────────────────────────────────────────────
// djb2 hash — fast, no crypto dependency, sufficient for cache keying and log identity.

export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h) ^ (text.charCodeAt(i) & 0xff);
    h = h >>> 0; // keep 32-bit unsigned
  }
  return h.toString(16).padStart(8, "0");
}

// ── Policy verdicts ───────────────────────────────────────────────────────────

export type TtsPolicyVerdict = "ALLOW" | "DENY" | "REQUIRE_USER_APPROVAL";

export interface TtsPolicyDecision {
  readonly verdict: TtsPolicyVerdict;
  readonly reason: string;
  readonly textHash: string;
  readonly textLength: number;
  readonly voiceId: string;
  readonly riskLevel: string;
}

// ── TTS request context (text is required for synthesis but never logged) ──────

export interface TtsPolicyRequest {
  readonly agentId: string;
  readonly text: string;
  readonly voiceId: string;
  readonly language: string;
  readonly correlationId?: string;
}

// ── Cloud detection ───────────────────────────────────────────────────────────
// Guard against accidental remote TTS calls. Whitelisted local origins only.

const LOCAL_ORIGINS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "0.0.0.0",
]);

export function isLocalEndpoint(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return LOCAL_ORIGINS.has(host) || host.endsWith(".local");
  } catch {
    return false;
  }
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface TtsPolicyLayerApi {
  evaluate(request: TtsPolicyRequest): TtsPolicyDecision;
  assertLocalEndpoint(url: string): void;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createTtsPolicyLayer(policyEngine: PolicyEngineApi): TtsPolicyLayerApi {
  return {
    evaluate(request) {
      const textHash = hashText(request.text);
      const textLength = request.text.length;

      const evalRequest: EvaluationRequest = {
        agentId: request.agentId,
        action: "synthesize",
        capability: "tts.synthesize.local",
        resource: `tts://local/voice/${request.voiceId}`,
        context: {
          // Text is NEVER placed in context — only its fingerprint
          textHash,
          textLength,
          voiceId: request.voiceId,
          language: request.language,
        },
        correlationId: request.correlationId,
      };

      const decision = policyEngine.evaluate(evalRequest);

      return {
        verdict: decision.verdict,
        reason: decision.reason,
        textHash,
        textLength,
        voiceId: request.voiceId,
        riskLevel: decision.riskLevel,
      };
    },

    assertLocalEndpoint(url) {
      if (!isLocalEndpoint(url)) {
        throw new Error(
          `TTS policy violation: endpoint ${url} is not a local address. ` +
            "Only local TTS synthesis is permitted — no cloud TTS allowed.",
        );
      }
    },
  };
}
