import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { ModelProviderApi, ModelProviderStatus } from "./index.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ProviderStatusRecord {
  name: string;
  status: ModelProviderStatus;
  latencyMs?: number;
  checkedAt?: number;
  error?: string;
}

export interface HealthMonitorOptions {
  bus?: EventBusApi;
  intervalMs?: number;
}

export interface HealthMonitorApi {
  start(): void;
  stop(): void;
  checkNow(): Promise<void>;
  getStatuses(): readonly ProviderStatusRecord[];
  addProvider(provider: ModelProviderApi): void;
  removeProvider(name: string): void;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createHealthMonitor(options: HealthMonitorOptions = {}): HealthMonitorApi {
  const bus = options.bus;
  const intervalMs = options.intervalMs ?? 30_000;

  const providers = new Map<string, ModelProviderApi>();
  const statuses = new Map<string, ProviderStatusRecord>();
  let timer: ReturnType<typeof setInterval> | null = null;

  function emit(event: ReturnType<typeof createRuntimeEvent>): void {
    if (bus) {
      bus.publish(event).catch(() => {});
    }
  }

  async function checkProvider(provider: ModelProviderApi): Promise<void> {
    const previousRecord = statuses.get(provider.name);
    const previousStatus = previousRecord?.status ?? "UNKNOWN";

    let available: boolean;
    const startedAt = Date.now();

    try {
      available = await provider.isAvailable();
    } catch {
      available = false;
    }

    const latencyMs = Date.now() - startedAt;
    const health = provider.getHealth();
    const newStatus: ModelProviderStatus = available ? "HEALTHY" : "UNAVAILABLE";

    const record: ProviderStatusRecord = {
      name: provider.name,
      status: newStatus,
      latencyMs,
      checkedAt: Date.now(),
      ...(health.error ? { error: health.error } : {}),
    };
    statuses.set(provider.name, record);

    // Emit transition events only when status actually changes
    if (previousStatus !== newStatus) {
      if (newStatus === "HEALTHY") {
        emit(
          createRuntimeEvent({
            type: "ai.provider.connected",
            source: "health-monitor",
            priority: "high",
            payload: {
              providerId: provider.name,
              previousStatus,
              latencyMs,
            },
          }),
        );
      } else if (newStatus === "UNAVAILABLE") {
        emit(
          createRuntimeEvent({
            type: "ai.provider.failed",
            source: "health-monitor",
            priority: "high",
            payload: {
              providerId: provider.name,
              previousStatus,
              latencyMs,
              error: health.error ?? "Provider unavailable",
            },
          }),
        );
      }
    }
  }

  async function runCheck(): Promise<void> {
    const checks = Array.from(providers.values()).map((p) => checkProvider(p).catch(() => {}));
    await Promise.all(checks);
  }

  return {
    start(): void {
      if (timer !== null) return;
      timer = setInterval(() => {
        runCheck().catch(() => {});
      }, intervalMs);
    },

    stop(): void {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },

    async checkNow(): Promise<void> {
      await runCheck();
    },

    getStatuses(): readonly ProviderStatusRecord[] {
      return Array.from(statuses.values());
    },

    addProvider(provider: ModelProviderApi): void {
      providers.set(provider.name, provider);
    },

    removeProvider(name: string): void {
      providers.delete(name);
      statuses.delete(name);
    },
  };
}
