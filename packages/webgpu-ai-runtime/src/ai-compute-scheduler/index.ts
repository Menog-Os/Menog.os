// Async priority queue for GPU/CPU compute jobs.
// Concurrency-limited: at most `maxConcurrency` jobs run simultaneously.

import { createId, now } from "@menog-os/shared-types";

// ── Job model ─────────────────────────────────────────────────────────────────

export type JobStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
export type JobPriority = "low" | "normal" | "high";

export interface ComputeJob<TInput = unknown> {
  readonly id: string;
  readonly kernelId: string;
  readonly agentId: string;
  readonly input: TInput;
  readonly priority: JobPriority;
  readonly submittedAt: number;
  readonly correlationId?: string;
}

export interface JobResult<TOutput = unknown> {
  readonly jobId: string;
  readonly kernelId: string;
  readonly status: "completed" | "failed" | "cancelled";
  readonly output: TOutput | null;
  readonly error: string | null;
  readonly startedAt: number;
  readonly completedAt: number;
  readonly durationMs: number;
}

// ── Scheduler stats ───────────────────────────────────────────────────────────

export interface SchedulerStats {
  readonly queued: number;
  readonly running: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly totalSubmitted: number;
  readonly averageDurationMs: number;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface AiComputeSchedulerApi {
  submit<TInput, TOutput>(
    spec: Omit<ComputeJob<TInput>, "id" | "submittedAt">,
    executor: (job: ComputeJob<TInput>) => Promise<TOutput>,
  ): Promise<JobResult<TOutput>>;

  cancel(jobId: string): boolean;
  getStats(): SchedulerStats;
  drain(): Promise<void>;
}

// ── Priority ordering ─────────────────────────────────────────────────────────

const PRIORITY_WEIGHT: Record<JobPriority, number> = { high: 2, normal: 1, low: 0 };

// ── Internal queue entry ──────────────────────────────────────────────────────

interface QueueEntry<TInput = unknown, TOutput = unknown> {
  readonly job: ComputeJob<TInput>;
  readonly executor: (job: ComputeJob<TInput>) => Promise<TOutput>;
  readonly resolve: (result: JobResult<TOutput>) => void;
  cancelled: boolean;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createAiComputeScheduler(maxConcurrency = 2): AiComputeSchedulerApi {
  const queue: QueueEntry[] = [];
  const cancelledIds = new Set<string>();

  let running = 0;
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  let totalSubmitted = 0;
  let totalDurationMs = 0;

  function tryDequeue(): void {
    while (running < maxConcurrency && queue.length > 0) {
      const entry = queue.shift()!;

      if (entry.cancelled || cancelledIds.has(entry.job.id)) {
        cancelledIds.delete(entry.job.id);
        cancelled++;
        entry.resolve({
          jobId: entry.job.id,
          kernelId: entry.job.kernelId,
          status: "cancelled",
          output: null,
          error: "Cancelled before execution",
          startedAt: now(),
          completedAt: now(),
          durationMs: 0,
        });
        continue;
      }

      running++;
      const startedAt = now();

      entry.executor(entry.job as ComputeJob<unknown>).then((output) => {
        running--;
        const completedAt = now();
        const durationMs = completedAt - startedAt;
        completed++;
        totalDurationMs += durationMs;

        entry.resolve({
          jobId: entry.job.id,
          kernelId: entry.job.kernelId,
          status: "completed",
          output,
          error: null,
          startedAt,
          completedAt,
          durationMs,
        });
        tryDequeue();
      }).catch((err: unknown) => {
        running--;
        const completedAt = now();
        const durationMs = completedAt - startedAt;
        failed++;
        totalDurationMs += durationMs;

        entry.resolve({
          jobId: entry.job.id,
          kernelId: entry.job.kernelId,
          status: "failed",
          output: null,
          error: err instanceof Error ? err.message : String(err),
          startedAt,
          completedAt,
          durationMs,
        });
        tryDequeue();
      });
    }
  }

  return {
    submit(spec, executor) {
      totalSubmitted++;
      const job: ComputeJob<typeof spec.input> = {
        id: createId("job"),
        kernelId: spec.kernelId,
        agentId: spec.agentId,
        input: spec.input,
        priority: spec.priority ?? "normal",
        submittedAt: now(),
        correlationId: spec.correlationId,
      };

      return new Promise((resolve) => {
        const entry: QueueEntry = {
          job: job as ComputeJob<unknown>,
          executor: executor as (job: ComputeJob<unknown>) => Promise<unknown>,
          resolve: resolve as (result: JobResult<unknown>) => void,
          cancelled: false,
        };

        // Insert in priority order (high → normal → low)
        const weight = PRIORITY_WEIGHT[job.priority];
        let insertAt = queue.length;
        for (let i = 0; i < queue.length; i++) {
          if (PRIORITY_WEIGHT[queue[i]!.job.priority] < weight) {
            insertAt = i;
            break;
          }
        }
        queue.splice(insertAt, 0, entry);
        tryDequeue();
      });
    },

    cancel(jobId) {
      // Mark queued entry
      const entry = queue.find((e) => e.job.id === jobId);
      if (entry) {
        entry.cancelled = true;
        return true;
      }
      // Already running — mark for post-completion cancellation signal (best effort)
      cancelledIds.add(jobId);
      return false;
    },

    getStats() {
      const doneCount = completed + failed;
      return {
        queued: queue.length,
        running,
        completed,
        failed,
        cancelled,
        totalSubmitted,
        averageDurationMs: doneCount > 0 ? Math.round(totalDurationMs / doneCount) : 0,
      };
    },

    drain() {
      if (running === 0 && queue.length === 0) return Promise.resolve();
      return new Promise((resolve) => {
        const interval = setInterval(() => {
          if (running === 0 && queue.length === 0) {
            clearInterval(interval);
            resolve();
          }
        }, 16);
      });
    },
  };
}
