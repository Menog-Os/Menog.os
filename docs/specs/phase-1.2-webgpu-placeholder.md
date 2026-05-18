# Spec: WebGPU AI Runtime Placeholder

**Status:** Draft  
**Phase:** 1.2 (interface only) → Phase 2 (implementation)  
**Kind:** Component Spec  
**Parent spec:** `phase-1.2-local-ai-stack.md`  
**Package:** `packages/webgpu-inference`  
**Entry point:** `packages/webgpu-inference/src/index.ts`

---

## 1. Responsibility

The WebGPU AI Runtime Placeholder defines the **complete typed surface** for in-process GPU inference so that Phase 2 implementation work can begin without any interface churn. In Phase 1.2, the adapter:

1. Exports all types and interfaces needed by the router and future kernel authors
2. Probes WebGPU hardware availability via an injectable `GpuDetectorFn` — the only code that runs at runtime
3. Returns `false` from `isAvailable()` unconditionally — the provider router never selects it in normal operation
4. Throws `TtsProviderError("NOT_IMPLEMENTED")` from every execution path — `complete()`, `loadModel()`
5. Registers in the router as `isPlaceholder: true`, triggering the router's `phase2_placeholder` exclusion rule

The adapter does **not** in Phase 1.2:
- Execute any WebGPU shader code
- Allocate GPU memory
- Load any model weights
- Implement tokenization or logit sampling
- Perform any matrix operations

Everything in Phase 2 that uses this adapter will implement against the interfaces defined here without changing them.

---

## 2. WebGPU Capability Types

### 2.1 Detection result

```typescript
// packages/webgpu-inference/src/index.ts

/**
 * Reason why WebGPU inference is not available.
 * "not_checked" is the initial state before detectCapabilities() is called.
 */
export type GpuUnsupportedReason =
  | "not_checked"               // detectCapabilities() not yet called
  | "webgpu_not_available"      // navigator.gpu is absent (old browser / Node.js default)
  | "no_adapter_found"          // requestAdapter() returned null — no compatible GPU
  | "device_creation_failed"    // adapter found but GPUDevice creation failed
  | "insufficient_vram"         // detected VRAM below minimum threshold
  | "environment_node"          // running in Node.js without a wgpu native binding
  | "detector_threw";           // gpuDetector function itself threw an error

/**
 * The result of probing WebGPU hardware availability.
 * Returned by detectCapabilities() and stored in getCapabilities().
 */
export interface GpuCapabilityResult {
  /** Whether this environment supports WebGPU inference. */
  readonly supported: boolean;
  /**
   * Reason for non-support. null when supported === true.
   */
  readonly reason: GpuUnsupportedReason | null;
  /** Adapter info when supported === true; null otherwise. */
  readonly adapter: GpuAdapterInfo | null;
  /** Device limits when supported === true; null otherwise. */
  readonly limits: GpuLimits | null;
  /** Estimated VRAM in bytes. 0 when unknown or unsupported. */
  readonly estimatedVramBytes: number;
  /** Unix timestamp of the detection probe. */
  readonly detectedAt: number;
}

export interface GpuAdapterInfo {
  /** GPU vendor string, e.g. "apple", "nvidia", "amd", "intel". */
  readonly vendor: string;
  /** Architecture string, e.g. "apple-m3", "ampere", "rdna3". */
  readonly architecture: string;
  /** Device name string from the driver. */
  readonly device: string;
  /** Human-readable description. */
  readonly description: string;
}

export interface GpuLimits {
  /** Maximum size of a GPUBuffer in bytes. */
  readonly maxBufferSize: number;
  /** Maximum workgroup size for compute shaders (product of x × y × z). */
  readonly maxComputeWorkgroupsPerDimension: number;
  /** Maximum size of a storage buffer binding in bytes. */
  readonly maxStorageBufferBindingSize: number;
  /** Maximum number of bind groups. */
  readonly maxBindGroups: number;
}
```

### 2.2 Tensor abstractions

These types define how inputs and outputs flow through WebGPU kernels in Phase 2. In Phase 1.2 they are type definitions only — no values of these types are created at runtime.

```typescript
/** Supported numeric data types for GPU tensors. */
export type TensorDtype =
  | "float32"   // 4 bytes per element — full precision
  | "float16"   // 2 bytes per element — half precision (requires WebGPU f16 feature)
  | "int8"      // 1 byte per element — quantised (W8A8)
  | "int32"     // 4 bytes per element
  | "uint8"     // 1 byte per element — quantised (W8A8 activations)
  | "bfloat16"; // 2 bytes per element — Brain Float (requires extension)

/** Shape of a tensor as a fixed-length tuple of non-negative integers. */
export type TensorShape = readonly number[];

/**
 * Metadata describing a tensor's memory layout.
 * Used to allocate GPUBuffers in Phase 2 without copying data.
 */
export interface TensorDescriptor {
  readonly shape: TensorShape;
  readonly dtype: TensorDtype;
  /** Total number of elements: product of all shape dimensions. */
  readonly numel: number;
  /** Memory size in bytes: numel × bytesPerElement(dtype). */
  readonly byteSize: number;
  /** Optional human-readable label for debugging. */
  readonly label?: string;
}

/**
 * A named input tensor for a WebGPU forward pass.
 * In Phase 1.2: type definition only.
 * In Phase 2: wraps a GPUBuffer.
 */
export interface GpuTensorInput {
  readonly name: string;
  readonly descriptor: TensorDescriptor;
  /** Raw data to upload to the GPU. Must have byteLength === descriptor.byteSize. */
  readonly data: ArrayBuffer | SharedArrayBuffer;
}

/**
 * A named output tensor returned from a WebGPU forward pass.
 * In Phase 1.2: type definition only.
 * In Phase 2: read back from a GPUBuffer.
 */
export interface GpuTensorOutput {
  readonly name: string;
  readonly descriptor: TensorDescriptor;
  /** Data read back from the GPU. */
  readonly data: ArrayBuffer;
}
```

### 2.3 Model loading placeholder

```typescript
export interface WebGpuModelLoadOptions {
  /** Model identifier, e.g. "bonsai-8b-webgpu". */
  model_id: string;
  /** Absolute path to the model weights file (GGUF or safetensors). */
  model_path: string;
  /** Preferred weight dtype for GPU upload. Default: "float16". */
  dtype?: TensorDtype;
  /** Maximum context window in tokens. Default: 4096. */
  max_context_tokens?: number;
}

/**
 * Result of attempting to load a model onto the GPU.
 * In Phase 1.2: loading always fails with NOT_IMPLEMENTED.
 */
export interface WebGpuModelLoadResult {
  /** Always false in Phase 1.2. */
  readonly loaded: false;
  readonly reason: "NOT_IMPLEMENTED";
}
```

### 2.4 Forward pass placeholder

```typescript
/**
 * Input for a single GPU forward pass (one decode step).
 * In Phase 1.2: type definition only — passing this to runForward() always throws.
 */
export interface GpuForwardPassInput {
  readonly model_id: string;
  readonly inputs: readonly GpuTensorInput[];
  readonly output_names: readonly string[];
}

/**
 * Output of a single GPU forward pass.
 * In Phase 1.2: never returned — runForward() always throws NOT_IMPLEMENTED.
 */
export interface GpuForwardPassOutput {
  readonly model_id: string;
  readonly outputs: readonly GpuTensorOutput[];
  readonly duration_ms: number;
}
```

---

## 3. Extended Provider Interface

`WebGpuInferenceApi` extends `ModelProviderApi` from `@menog-os/ai-provider`. The router interacts only through `ModelProviderApi`. Code with direct access (e.g., dashboard AI tab) may use `WebGpuInferenceApi` for introspection.

```typescript
import type { ModelProviderApi } from "@menog-os/ai-provider";

export interface WebGpuInferenceApi extends ModelProviderApi {
  /**
   * Probe the runtime environment for WebGPU support.
   * Updates the internal capability cache.
   * Never throws — wraps all detector errors in GpuCapabilityResult.
   */
  detectCapabilities(): Promise<GpuCapabilityResult>;

  /**
   * Return the last result from detectCapabilities(), or a default
   * { supported: false, reason: "not_checked" } if never called.
   * Synchronous and never throws.
   */
  getCapabilities(): GpuCapabilityResult;

  /**
   * Attempt to load a model onto the GPU.
   * Phase 1.2: always throws WebGpuError("NOT_IMPLEMENTED").
   */
  loadModel(options: WebGpuModelLoadOptions): Promise<WebGpuModelLoadResult>;

  /**
   * Execute a single forward pass on a previously loaded model.
   * Phase 1.2: always throws WebGpuError("NOT_IMPLEMENTED").
   */
  runForward(input: GpuForwardPassInput): Promise<GpuForwardPassOutput>;
}
```

---

## 4. Error Type

```typescript
export const WebGpuErrorCode = {
  NOT_IMPLEMENTED:     "NOT_IMPLEMENTED",   // all execution paths in Phase 1.2
  GPU_NOT_AVAILABLE:   "GPU_NOT_AVAILABLE", // isAvailable() false at call time
  MODEL_NOT_LOADED:    "MODEL_NOT_LOADED",  // runForward() before loadModel()
  TENSOR_SHAPE_ERROR:  "TENSOR_SHAPE_ERROR", // descriptor mismatch (Phase 2)
  SHADER_COMPILE_ERROR:"SHADER_COMPILE_ERROR", // shader compilation failed (Phase 2)
  OOM:                 "OOM",              // out of GPU memory (Phase 2)
} as const;

export type WebGpuErrorCode =
  (typeof WebGpuErrorCode)[keyof typeof WebGpuErrorCode];

export class WebGpuError extends Error {
  readonly code: WebGpuErrorCode;
  constructor(code: WebGpuErrorCode, message: string) {
    super(message);
    this.name = "WebGpuError";
    this.code = code;
  }
}
```

---

## 5. Factory

### 5.1 Injectable GPU detector

The GPU detector is a callback that performs the actual `navigator.gpu` probe. It is injectable so that tests never require a real browser or native WebGPU binding.

```typescript
/**
 * A function that probes the runtime environment for WebGPU support.
 * Must never throw — catching all errors is the function's responsibility.
 * Returns a structured GpuCapabilityResult.
 */
export type GpuDetectorFn = () => Promise<GpuCapabilityResult>;
```

**Default detector** (used in production):

```typescript
const defaultGpuDetector: GpuDetectorFn = async () => {
  // In Node.js, navigator is not defined
  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    return {
      supported: false,
      reason: "environment_node",
      adapter: null,
      limits: null,
      estimatedVramBytes: 0,
      detectedAt: Date.now(),
    };
  }
  try {
    const gpuAdapter = await (navigator as Navigator & { gpu: GPU }).gpu.requestAdapter();
    if (!gpuAdapter) {
      return {
        supported: false,
        reason: "no_adapter_found",
        adapter: null,
        limits: null,
        estimatedVramBytes: 0,
        detectedAt: Date.now(),
      };
    }
    const info = await gpuAdapter.requestAdapterInfo?.() ?? null;
    return {
      supported: true,
      reason: null,
      adapter: info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : null,
      limits: {
        maxBufferSize: gpuAdapter.limits.maxBufferSize,
        maxComputeWorkgroupsPerDimension: gpuAdapter.limits.maxComputeWorkgroupsPerDimension,
        maxStorageBufferBindingSize: gpuAdapter.limits.maxStorageBufferBindingSize,
        maxBindGroups: gpuAdapter.limits.maxBindGroups,
      },
      estimatedVramBytes: 0, // not exposed by WebGPU API
      detectedAt: Date.now(),
    };
  } catch (err) {
    return {
      supported: false,
      reason: "detector_threw",
      adapter: null,
      limits: null,
      estimatedVramBytes: 0,
      detectedAt: Date.now(),
    };
  }
};
```

### 5.2 Factory options and signature

```typescript
export interface WebGpuInferenceOptions {
  /** Optional provider ID override. Default: "future-webgpu". */
  providerId?: string;
  /** EventBus for emitting webgpu.* events. Suppressed if absent. */
  bus?: EventBusApi;
  /**
   * Injectable GPU detector. Defaults to the navigator.gpu-based detector.
   * Pass a mock that returns a structured GpuCapabilityResult in tests.
   */
  gpuDetector?: GpuDetectorFn;
}

export function createWebGpuInferenceAdapter(
  options?: WebGpuInferenceOptions,
): WebGpuInferenceApi;
```

---

## 6. Adapter Behaviour (Phase 1.2 Contract)

Every method's Phase 1.2 behaviour is specified below. These are **invariants** — Phase 2 may add capability but must not break these contracts for callers that still need the fallback path.

### 6.1 `ModelProviderApi` methods

| Method | Phase 1.2 behaviour |
|--------|---------------------|
| `name` | `"future-webgpu"` (or custom `providerId`) |
| `displayName` | `"WebGPU Inference (Phase 2 Placeholder)"` |
| `kind` | `"llm"` |
| `priority` | `99` |
| `boot()` | Calls `detectCapabilities()`; always resolves; emits `webgpu.capability.detected` |
| `shutdown()` | Clears cached capability; always resolves |
| `isAvailable()` | **Always returns `false`** — never probes GPU; no cache |
| `getHealth()` | Returns `{ status: "UNAVAILABLE" }` when capability.supported === false; `"UNKNOWN"` before boot |
| `complete()` | **Always throws** `WebGpuError("NOT_IMPLEMENTED", "WebGPU inference is not implemented in Phase 1.2. Use PrismML or MLX providers instead.")` |

### 6.2 `WebGpuInferenceApi` methods

| Method | Phase 1.2 behaviour |
|--------|---------------------|
| `detectCapabilities()` | Calls `gpuDetector()`; caches result; emits `webgpu.capability.detected`; never throws |
| `getCapabilities()` | Returns cached result or `{ supported: false, reason: "not_checked", ... }` |
| `loadModel()` | **Always throws** `WebGpuError("NOT_IMPLEMENTED", ...)` |
| `runForward()` | **Always throws** `WebGpuError("NOT_IMPLEMENTED", ...)` |

### 6.3 Router registration descriptor

The router registration preset for this adapter:

```typescript
import { PROVIDER_DEFAULTS } from "@menog-os/ai-provider";

const webGpuRegistration: ProviderRegistration = {
  provider: createWebGpuInferenceAdapter(),
  ...PROVIDER_DEFAULTS.FUTURE_WEBGPU, // isPlaceholder: true
  memoryRequiredMb: 0,
  taskAffinity: [],
  requiresNetwork: false,
  tags: ["placeholder", "webgpu", "phase2"],
};
```

The `isPlaceholder: true` flag ensures the router's `phase2_placeholder` filter excludes this provider before any scoring or availability check runs.

### 6.4 Fallback path

When a caller passes `preferredProviderId: "future-webgpu"` to the router:

1. The router's hard filter excludes the provider (`reason: "phase2_placeholder"`)
2. No other providers are excluded by this preference
3. The router selects the next available provider (e.g., `prismml-bonsai`)
4. `RoutingDecision.fallback = true`
5. `RoutingDecision.preferenceHonoured = false`

This means callers can speculatively request WebGPU and silently receive the best available local provider — no special handling needed.

---

## 7. Events

```
webgpu.capability.detected    → after detectCapabilities() probe
```

**`webgpu.capability.detected`**
```typescript
payload: {
  provider_id: string;
  supported: boolean;
  reason: GpuUnsupportedReason | null;
  vendor: string | null;          // adapter.vendor if present
  architecture: string | null;
  estimatedVramBytes: number;
  detectedAt: number;
}
```

This event is informational (`priority: "normal"`). It is not audited — capability detection is a passive system probe, not a policy decision.

---

## 8. Utility Exports

The package exports utility functions used by Phase 2 kernel authors:

```typescript
/**
 * Calculate total number of elements in a tensor shape.
 * Example: numel([2, 3, 4]) === 24
 */
export function numel(shape: TensorShape): number;

/**
 * Calculate byte size of a tensor given its shape and dtype.
 */
export function tensorByteSize(shape: TensorShape, dtype: TensorDtype): number;

/**
 * Create a TensorDescriptor from shape and dtype.
 */
export function makeTensorDescriptor(
  shape: TensorShape,
  dtype: TensorDtype,
  label?: string,
): TensorDescriptor;

/** Bytes per element for each supported dtype. */
export const DTYPE_BYTE_SIZE: Record<TensorDtype, number>;
```

These are pure, synchronous functions with zero side effects. They compile and work correctly in Phase 1.2 and do not require a GPU.

---

## 9. Test Specification

### 9.1 File location

```
packages/webgpu-inference/src/__tests__/webgpu.test.ts
```

### 9.2 Test setup

```typescript
import { vi, describe, it, expect } from "vitest";
import {
  createWebGpuInferenceAdapter,
  WebGpuError,
  numel,
  tensorByteSize,
  makeTensorDescriptor,
  DTYPE_BYTE_SIZE,
} from "../index.ts";
import type { GpuCapabilityResult, GpuDetectorFn } from "../index.ts";

const SUPPORTED_RESULT: GpuCapabilityResult = {
  supported: true,
  reason: null,
  adapter: { vendor: "apple", architecture: "apple-m3", device: "Apple M3", description: "Apple M3 GPU" },
  limits: { maxBufferSize: 256 * 1024 * 1024, maxComputeWorkgroupsPerDimension: 65535, maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBindGroups: 4 },
  estimatedVramBytes: 0,
  detectedAt: Date.now(),
};

const UNSUPPORTED_RESULT: GpuCapabilityResult = {
  supported: false,
  reason: "environment_node",
  adapter: null,
  limits: null,
  estimatedVramBytes: 0,
  detectedAt: Date.now(),
};

function supportedDetector(): GpuDetectorFn {
  return vi.fn().mockResolvedValue(SUPPORTED_RESULT);
}

function unsupportedDetector(reason: GpuCapabilityResult["reason"] = "environment_node"): GpuDetectorFn {
  return vi.fn().mockResolvedValue({ ...UNSUPPORTED_RESULT, reason });
}

function throwingDetector(): GpuDetectorFn {
  return vi.fn().mockRejectedValue(new Error("GPU exploded"));
}
```

### 9.3 Capability detection tests

**`describe("detectCapabilities")`**

| Test | Detector | Expected |
|------|----------|----------|
| returns GpuCapabilityResult with supported:true | supportedDetector | `result.supported === true` |
| returns GpuCapabilityResult with supported:false | unsupportedDetector | `result.supported === false` |
| never throws when detector throws | throwingDetector | resolves (no throw) |
| captures thrown error as reason "detector_threw" | throwingDetector | `result.reason === "detector_threw"` |
| caches result for subsequent getCapabilities() | supportedDetector | `getCapabilities()` returns same object |
| calls detector once per detectCapabilities() call | detect twice | detector called twice |
| emits webgpu.capability.detected event | detect + bus | event published |
| event payload.supported matches result | detect supported | `event.payload.supported === true` |
| event payload.vendor from adapter info | detect supported | `event.payload.vendor === "apple"` |
| event payload.reason null when supported | detect supported | `event.payload.reason === null` |

### 9.4 getCapabilities tests

**`describe("getCapabilities")`**

| Test | Scenario | Expected |
|------|----------|----------|
| returns { supported: false, reason: "not_checked" } before first detect | fresh adapter | `reason === "not_checked"` |
| returns cached result after detectCapabilities() | detect then get | non-null adapter info |
| is synchronous | — | not a Promise |
| never throws | any state | no throw |

### 9.5 isAvailable tests

**`describe("isAvailable")`**

| Test | Scenario | Expected |
|------|----------|----------|
| always returns false regardless of GPU support | supportedDetector | `false` |
| always returns false when GPU unsupported | unsupportedDetector | `false` |
| always returns false before boot | no boot | `false` |
| never throws | any state | resolves to `false` |

### 9.6 complete() placeholder tests

**`describe("complete")`**

| Test | Expected |
|------|----------|
| always throws WebGpuError | any request | throws |
| error code is NOT_IMPLEMENTED | any request | `err.code === "NOT_IMPLEMENTED"` |
| error message mentions Phase 1.2 | any request | message contains "Phase 1.2" |
| error message suggests PrismML as alternative | any request | message contains "PrismML" |

### 9.7 loadModel and runForward tests

**`describe("loadModel and runForward")`**

| Test | Expected |
|------|----------|
| loadModel always throws NOT_IMPLEMENTED | any options | throws |
| runForward always throws NOT_IMPLEMENTED | any input | throws |
| loadModel error code is NOT_IMPLEMENTED | | `code === "NOT_IMPLEMENTED"` |
| runForward error code is NOT_IMPLEMENTED | | `code === "NOT_IMPLEMENTED"` |

### 9.8 Boot and lifecycle tests

**`describe("boot and lifecycle")`**

| Test | Expected |
|------|----------|
| boot() resolves even when GPU unsupported | unsupportedDetector | resolves |
| boot() calls detectCapabilities() internally | boot + detect check | detector called |
| getHealth() returns UNKNOWN before boot | no boot | `status === "UNKNOWN"` |
| getHealth() returns UNAVAILABLE after boot with unsupported GPU | unsupported + boot | `status === "UNAVAILABLE"` |
| shutdown() resolves | — | resolves |
| shutdown() clears cached capabilities | detect then shutdown then get | `reason === "not_checked"` |

### 9.9 Fallback path tests

**`describe("router fallback")`**

| Test | Setup | Expected |
|------|-------|----------|
| router skips webgpu when isPlaceholder:true | register webgpu + real provider | real provider wins |
| router selects real provider with fallback:true | prefer webgpu | `decision.fallback === true` |
| preferenceHonoured:false when webgpu filtered | prefer webgpu | `decision.preferenceHonoured === false` |
| rejection reason is phase2_placeholder | register webgpu only | throws NO_PROVIDER_AVAILABLE with reason |

### 9.10 Utility function tests

**`describe("tensor utilities")`**

| Test | Input | Expected |
|------|-------|----------|
| numel([2, 3, 4]) === 24 | [2,3,4] | 24 |
| numel([1]) === 1 | [1] | 1 |
| numel([]) === 1 | [] | 1 (empty = scalar) |
| tensorByteSize([4, 4], "float32") === 64 | — | 64 |
| tensorByteSize([4, 4], "float16") === 32 | — | 32 |
| tensorByteSize([4, 4], "int8") === 16 | — | 16 |
| makeTensorDescriptor returns correct numel and byteSize | [2,3], float32 | numel=6, byteSize=24 |
| makeTensorDescriptor sets label | label="embedding" | descriptor.label === "embedding" |
| DTYPE_BYTE_SIZE.float32 === 4 | — | 4 |
| DTYPE_BYTE_SIZE.float16 === 2 | — | 2 |
| DTYPE_BYTE_SIZE.int8 === 1 | — | 1 |

### 9.11 Required test count

Target: **≥ 45 tests**. All pass with `pnpm vitest run packages/webgpu-inference`.

---

## 10. Implementation Checklist

```
packages/webgpu-inference/package.json
  [ ] name: "@menog-os/webgpu-inference"
  [ ] dependencies: @menog-os/shared-types, @menog-os/event-bus, @menog-os/ai-provider
  [ ] type: "module"

packages/webgpu-inference/tsconfig.json
  [ ] extends ../../tsconfig.base.json
  [ ] references: shared-types, event-bus, ai-provider

packages/webgpu-inference/src/index.ts
  [ ] GpuUnsupportedReason union type (7 values)
  [ ] GpuCapabilityResult interface
  [ ] GpuAdapterInfo interface
  [ ] GpuLimits interface
  [ ] TensorDtype union type (6 values)
  [ ] TensorShape type
  [ ] TensorDescriptor interface
  [ ] GpuTensorInput interface
  [ ] GpuTensorOutput interface
  [ ] WebGpuModelLoadOptions interface
  [ ] WebGpuModelLoadResult interface
  [ ] GpuForwardPassInput interface
  [ ] GpuForwardPassOutput interface
  [ ] WebGpuInferenceApi extends ModelProviderApi
  [ ] WebGpuErrorCode constant + type
  [ ] WebGpuError class
  [ ] GpuDetectorFn type
  [ ] WebGpuInferenceOptions interface
  [ ] createWebGpuInferenceAdapter() factory
  [ ] defaultGpuDetector (navigator.gpu + Node.js guard)
  [ ] detectCapabilities() — call detector, cache, emit, never throw
  [ ] getCapabilities() — synchronous, returns cache or not_checked default
  [ ] isAvailable() — always returns false, never probes
  [ ] getHealth() — UNKNOWN → UNAVAILABLE based on capability
  [ ] boot() — calls detectCapabilities()
  [ ] shutdown() — clears cache
  [ ] complete() — always throws NOT_IMPLEMENTED
  [ ] loadModel() — always throws NOT_IMPLEMENTED
  [ ] runForward() — always throws NOT_IMPLEMENTED
  [ ] numel(shape) utility
  [ ] tensorByteSize(shape, dtype) utility
  [ ] makeTensorDescriptor(shape, dtype, label?) utility
  [ ] DTYPE_BYTE_SIZE constant

packages/webgpu-inference/src/__tests__/webgpu.test.ts
  [ ] detectCapabilities: 10+ tests
  [ ] getCapabilities: 4+ tests
  [ ] isAvailable: 4+ tests
  [ ] complete placeholder: 4+ tests
  [ ] loadModel + runForward: 4+ tests
  [ ] boot + lifecycle: 6+ tests
  [ ] router fallback: 4+ tests
  [ ] tensor utilities: 11+ tests
```

---

## 11. Phase 2 Extension Points

The following are left deliberately unspecified in Phase 1.2. Phase 2 authors should fill them in by editing this spec and implementing against the existing interface.

| Extension point | Phase 2 task |
|----------------|--------------|
| `GpuForwardPassInput` used as actual forward-pass input | Implement `runForward()` using compute shaders |
| `WebGpuModelLoadResult.loaded: false` becomes `true` | Implement `loadModel()` with GPUBuffer allocation |
| `estimatedVramBytes` always 0 | Use `navigator.gpu.requestAdapterInfo()` extensions or heuristics |
| `complete()` still throws | Wire tokenizer → `loadModel()` → `runForward()` → detokenizer |
| `isAvailable()` always returns false | Return `true` when model is loaded and GPU available |
| `getHealth()` status stays UNAVAILABLE | Transition to HEALTHY when a model is loaded |
| No shader code present | Add WGSL shader modules in `packages/webgpu-inference/src/shaders/` |
| No Bonsai kernel integration | Wire `BONSAI_CATALOGUE` model descriptors to WebGPU kernels |

---

## 12. Definition of Done

- [ ] Package compiles with `tsc --build` — zero TypeScript errors
- [ ] All exported interfaces are importable from `@menog-os/webgpu-inference` via Vitest alias
- [ ] `createWebGpuInferenceAdapter()` returns an object implementing `WebGpuInferenceApi` without throwing
- [ ] `isAvailable()` always returns `false` — verified by test
- [ ] `complete()` always throws `WebGpuError("NOT_IMPLEMENTED")` — verified by test
- [ ] `detectCapabilities()` never throws regardless of detector behaviour — verified by test
- [ ] `getCapabilities()` returns `{ reason: "not_checked" }` before any detection — verified by test
- [ ] `numel`, `tensorByteSize`, `makeTensorDescriptor`, `DTYPE_BYTE_SIZE` are pure functions with correct output — verified by test
- [ ] Router integration: registering with `isPlaceholder: true` results in `phase2_placeholder` rejection — verified by test
- [ ] `pnpm vitest run packages/webgpu-inference` exits 0 with ≥ 45 tests passing
- [ ] Root `tsconfig.json` references `packages/webgpu-inference`
- [ ] `vitest.config.ts` resolves `@menog-os/webgpu-inference` alias
