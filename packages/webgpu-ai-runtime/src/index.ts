// WebGPU-native AI execution abstraction.
// Detects WebGPU at boot; falls back to CPU/WASM transparently.
// Future Bonsai WebGPU model inference plugs in via WGSL kernel registration.

import { createRuntimeEvent } from "@menog-os/event-bus";
import type { EventBusApi } from "@menog-os/event-bus";
import type { PolicyEngineApi, EvaluationRequest } from "@menog-os/policy-engine";
import { createId, now } from "@menog-os/shared-types";

import { createTensorKernel } from "./tensor-kernel/index.ts";
import type { TensorKernelApi, Tensor, TensorDtype, TensorShape } from "./tensor-kernel/index.ts";

import { createGpuDeviceManager } from "./gpu-device-manager/index.ts";
import type { GpuDeviceManagerApi, GpuCapabilities, GpuDeviceHandle } from "./gpu-device-manager/index.ts";

import { createAiComputeScheduler } from "./ai-compute-scheduler/index.ts";
import type { AiComputeSchedulerApi, SchedulerStats, JobResult } from "./ai-compute-scheduler/index.ts";

import { createWasmFallbackEngine } from "./wasm-fallback-engine/index.ts";
import type { WasmFallbackEngineApi, FallbackKernelId, FallbackKernelInput } from "./wasm-fallback-engine/index.ts";

// Re-export sub-module types
export type { TensorDtype, TensorShape, Tensor, TensorKernelApi } from "./tensor-kernel/index.ts";
export type { GpuBackend, GpuCapabilities, GpuDeviceHandle, GpuDeviceManagerApi } from "./gpu-device-manager/index.ts";
export type { JobStatus, JobPriority, ComputeJob, JobResult, SchedulerStats, AiComputeSchedulerApi } from "./ai-compute-scheduler/index.ts";
export type { FallbackKernelId, FallbackKernelInput, FallbackKernelOutput, WasmFallbackEngineApi } from "./wasm-fallback-engine/index.ts";

// ── Event types ───────────────────────────────────────────────────────────────

export const GpuEventTypes = {
  GPU_DETECTED: "gpu.detected",
  GPU_COMPUTE_STARTED: "gpu.compute.started",
  GPU_COMPUTE_COMPLETED: "gpu.compute.completed",
  GPU_FALLBACK_TRIGGERED: "gpu.fallback.triggered",
} as const;

// ── Kernel request / result ───────────────────────────────────────────────────

export interface WebGpuKernelRequest {
  readonly kernelId: string;
  readonly agentId: string;
  readonly inputs: readonly Tensor[];
  readonly params?: Readonly<Record<string, number>>;
  readonly priority?: "low" | "normal" | "high";
  readonly correlationId?: string;
  readonly allowFallback?: boolean; // default true
}

export interface WebGpuKernelResult {
  readonly jobId: string;
  readonly kernelId: string;
  readonly output: Tensor;
  readonly backend: "webgpu" | "cpu";
  readonly fromFallback: boolean;
  readonly durationMs: number;
  readonly textHash: string; // unused — reserved for future encrypted input gating
}

// ── Diagnostics ───────────────────────────────────────────────────────────────

export interface WebGpuDiagnostics {
  readonly capabilities: GpuCapabilities | null;
  readonly scheduler: SchedulerStats;
  readonly kernelCount: number;
  readonly fallbackCount: number;
  readonly totalComputeMs: number;
  readonly lastComputeAt: number | null;
  readonly supportedKernels: readonly string[];
  readonly bootedAt: number | null;
}

// ── Options / API ─────────────────────────────────────────────────────────────

export interface WebGpuAiRuntimeOptions {
  bus: EventBusApi;
  policyEngine: PolicyEngineApi;
  maxConcurrency?: number;
}

export interface WebGpuAiRuntimeApi {
  boot(): Promise<void>;
  shutdown(): Promise<void>;

  // Kernel execution
  executeKernel(request: WebGpuKernelRequest): Promise<WebGpuKernelResult>;

  // Tensor helpers
  createTensor(shape: TensorShape, dtype?: TensorDtype, data?: ArrayLike<number>): Tensor;
  tensorFromArray(data: ArrayLike<number>, shape: TensorShape, dtype?: TensorDtype): Tensor;

  // Device & capabilities
  getCapabilities(): GpuCapabilities | null;
  getDeviceHandle(): GpuDeviceHandle | null;

  // Scheduler
  getSchedulerStats(): SchedulerStats;

  // Diagnostics
  getDiagnostics(): WebGpuDiagnostics;

  // Sub-systems exposed for daemon routes / simulation layer
  readonly tensorKernel: TensorKernelApi;
  readonly scheduler: AiComputeSchedulerApi;
  readonly fallbackEngine: WasmFallbackEngineApi;
  readonly deviceManager: GpuDeviceManagerApi;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createWebGpuAiRuntime(options: WebGpuAiRuntimeOptions): WebGpuAiRuntimeApi {
  const { bus, policyEngine } = options;

  const tensorKernel = createTensorKernel();
  const deviceManager = createGpuDeviceManager();
  const scheduler = createAiComputeScheduler(options.maxConcurrency ?? 2);
  const fallbackEngine = createWasmFallbackEngine(tensorKernel);

  let bootedAt: number | null = null;
  let kernelCount = 0;
  let fallbackCount = 0;
  let totalComputeMs = 0;
  let lastComputeAt: number | null = null;

  function emit(
    type: string,
    payload: Record<string, unknown>,
    priority: "low" | "normal" | "high" | "critical" = "normal",
    correlationId?: string,
  ): void {
    bus.publish(
      createRuntimeEvent({ type, source: "webgpu-ai-runtime", priority, payload, correlationId }),
    ).catch(() => {});
  }

  // ── GPU execution stub (WGSL path) ─────────────────────────────────────────
  // Future Bonsai WebGPU kernels plug in here. Returns null → triggers fallback.

  async function tryGpuExecute(
    _request: WebGpuKernelRequest,
    _handle: GpuDeviceHandle,
  ): Promise<Tensor | null> {
    // Placeholder: no WGSL shaders registered yet.
    // When WebGPU kernel registry is built, dispatch here.
    return null;
  }

  return {
    tensorKernel,
    scheduler,
    fallbackEngine,
    deviceManager,

    async boot() {
      const capabilities = await deviceManager.detect();
      await deviceManager.acquire();
      bootedAt = now();

      emit(
        GpuEventTypes.GPU_DETECTED,
        {
          backend: capabilities.backend,
          adapterName: capabilities.adapterName,
          adapterVendor: capabilities.adapterVendor,
          supportsF16: capabilities.supportsF16,
          maxBufferSize: capabilities.maxBufferSize,
          features: capabilities.features,
          detectedAt: capabilities.detectedAt,
        },
        "high",
      );
    },

    async shutdown() {
      await scheduler.drain();
      await deviceManager.release();
      bootedAt = null;
    },

    async executeKernel(request) {
      const allowFallback = request.allowFallback !== false;

      // ── Policy gate ──────────────────────────────────────────────────────────
      const evalRequest: EvaluationRequest = {
        agentId: request.agentId,
        action: "compute",
        capability: `gpu.compute.${request.kernelId}`,
        resource: `gpu://device/${deviceManager.getCurrentHandle()?.id ?? "unknown"}/kernel/${request.kernelId}`,
        context: {
          kernelId: request.kernelId,
          inputCount: request.inputs.length,
          backend: deviceManager.getCapabilities()?.backend ?? "unknown",
        },
        correlationId: request.correlationId,
      };

      const decision = policyEngine.evaluate(evalRequest);
      if (decision.verdict !== "ALLOW") {
        throw new Error(
          `GPU compute blocked by policy (${decision.verdict}): ${decision.reason}`,
        );
      }

      // ── Emit compute.started ────────────────────────────────────────────────
      const jobId = createId("gpu");
      emit(
        GpuEventTypes.GPU_COMPUTE_STARTED,
        {
          jobId,
          kernelId: request.kernelId,
          agentId: request.agentId,
          backend: deviceManager.getCapabilities()?.backend ?? "unknown",
          inputShapes: request.inputs.map((t) => t.shape),
          priority: request.priority ?? "normal",
        },
        "normal",
        request.correlationId,
      );

      const startedAt = now();

      // ── Schedule and execute ────────────────────────────────────────────────
      const jobResult: JobResult<Tensor> = await scheduler.submit<FallbackKernelInput, Tensor>(
        {
          kernelId: request.kernelId,
          agentId: request.agentId,
          input: {
            kernelId: request.kernelId as FallbackKernelId,
            inputs: request.inputs,
            params: request.params,
          },
          priority: request.priority ?? "normal",
          correlationId: request.correlationId,
        },
        async (job) => {
          const handle = deviceManager.getCurrentHandle();
          let output: Tensor | null = null;
          let fromFallback = false;

          // Attempt GPU execution if device is available
          if (handle?.isGpu) {
            output = await tryGpuExecute(request, handle);
          }

          // Fall through to CPU fallback
          if (output === null) {
            if (!allowFallback) {
              throw new Error(
                `GPU execution failed for kernel '${request.kernelId}' and allowFallback is false`,
              );
            }

            if (handle?.isGpu) {
              // WebGPU was available but kernel not implemented — emit fallback event
              emit(
                GpuEventTypes.GPU_FALLBACK_TRIGGERED,
                {
                  kernelId: request.kernelId,
                  agentId: request.agentId,
                  reason: "kernel not yet implemented in WGSL — using CPU fallback",
                  backend: "cpu",
                },
                "normal",
                request.correlationId,
              );
            }

            fromFallback = true;
            const fallbackResult = await fallbackEngine.execute(job.input as FallbackKernelInput);
            output = fallbackResult.output;
          }

          return output;
        },
      );

      if (jobResult.status !== "completed" || jobResult.output === null) {
        throw new Error(
          jobResult.error ?? `Kernel '${request.kernelId}' execution failed`,
        );
      }

      const durationMs = now() - startedAt;
      kernelCount++;
      totalComputeMs += durationMs;
      lastComputeAt = now();

      const isGpu = deviceManager.getCurrentHandle()?.isGpu ?? false;
      const fromFallback = !isGpu || true; // all kernels currently CPU until WGSL registry exists
      if (fromFallback) fallbackCount++;

      // ── Emit compute.completed ──────────────────────────────────────────────
      emit(
        GpuEventTypes.GPU_COMPUTE_COMPLETED,
        {
          jobId,
          kernelId: request.kernelId,
          agentId: request.agentId,
          backend: fromFallback ? "cpu" : "webgpu",
          fromFallback,
          outputShape: jobResult.output.shape,
          durationMs,
        },
        "normal",
        request.correlationId,
      );

      return {
        jobId,
        kernelId: request.kernelId,
        output: jobResult.output,
        backend: fromFallback ? "cpu" : "webgpu",
        fromFallback,
        durationMs,
        textHash: "",
      };
    },

    createTensor(shape, dtype = "f32", data) {
      return tensorKernel.create(shape, dtype, data);
    },

    tensorFromArray(data, shape, dtype = "f32") {
      return tensorKernel.fromArray(data, shape, dtype);
    },

    getCapabilities() {
      return deviceManager.getCapabilities();
    },

    getDeviceHandle() {
      return deviceManager.getCurrentHandle();
    },

    getSchedulerStats() {
      return scheduler.getStats();
    },

    getDiagnostics() {
      return {
        capabilities: deviceManager.getCapabilities(),
        scheduler: scheduler.getStats(),
        kernelCount,
        fallbackCount,
        totalComputeMs,
        lastComputeAt,
        supportedKernels: fallbackEngine.getSupportedKernels(),
        bootedAt,
      };
    },
  };
}
