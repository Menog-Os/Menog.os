// CPU-native fallback engine for AI kernels.
// Implements real typed-array arithmetic — no mocks.
// These are the same operations future WGSL shaders will accelerate.

import type { Tensor, TensorKernelApi } from "../tensor-kernel/index.ts";

// ── Supported kernels ─────────────────────────────────────────────────────────

export type FallbackKernelId =
  | "matmul"
  | "softmax"
  | "relu"
  | "gelu"
  | "layernorm"
  | "elementwise_add"
  | "elementwise_mul"
  | "transpose";

// ── I/O types ─────────────────────────────────────────────────────────────────

export interface FallbackKernelInput {
  readonly kernelId: FallbackKernelId;
  readonly inputs: readonly Tensor[];
  readonly params?: Readonly<Record<string, number>>;
}

export interface FallbackKernelOutput {
  readonly output: Tensor;
  readonly kernelId: FallbackKernelId;
  readonly durationMs: number;
  readonly backend: "cpu";
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface WasmFallbackEngineApi {
  execute(input: FallbackKernelInput): Promise<FallbackKernelOutput>;
  isKernelSupported(kernelId: string): boolean;
  getSupportedKernels(): readonly FallbackKernelId[];
}

// ── Kernel implementations ────────────────────────────────────────────────────

function asF32(t: Tensor): Float32Array {
  if (t.dtype !== "f32") throw new Error(`kernel expects f32 tensor, got ${t.dtype}`);
  return t.data as Float32Array;
}

// matmul: A[m,k] × B[k,n] → C[m,n]
function kernelMatmul(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [a, b] = inputs;
  if (!a || !b) throw new Error("matmul requires 2 inputs");
  if (a.shape.length !== 2 || b.shape.length !== 2) {
    throw new Error(`matmul expects 2D tensors, got [${a.shape}] and [${b.shape}]`);
  }

  const [m, k] = a.shape as [number, number];
  const [k2, n] = b.shape as [number, number];
  if (k !== k2) throw new Error(`matmul shape mismatch: [${m},${k}] × [${k2},${n}]`);

  const aData = asF32(a);
  const bData = asF32(b);
  const result = new Float32Array(m * n);

  for (let i = 0; i < m; i++) {
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let l = 0; l < k; l++) {
        sum += (aData[i * k + l] ?? 0) * (bData[l * n + j] ?? 0);
      }
      result[i * n + j] = sum;
    }
  }

  return tk.fromArray(result, [m, n], "f32");
}

// softmax over last dimension — numerically stable
function kernelSoftmax(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [input] = inputs;
  if (!input) throw new Error("softmax requires 1 input");

  const data = asF32(input);
  const lastDim = input.shape[input.shape.length - 1] ?? 1;
  const batchSize = input.elementCount / lastDim;
  const result = new Float32Array(input.elementCount);

  for (let b = 0; b < batchSize; b++) {
    const offset = b * lastDim;

    let maxVal = -Infinity;
    for (let i = 0; i < lastDim; i++) maxVal = Math.max(maxVal, data[offset + i] ?? -Infinity);

    let sumExp = 0;
    for (let i = 0; i < lastDim; i++) {
      const e = Math.exp((data[offset + i] ?? 0) - maxVal);
      result[offset + i] = e;
      sumExp += e;
    }

    for (let i = 0; i < lastDim; i++) result[offset + i] = (result[offset + i] ?? 0) / sumExp;
  }

  return tk.fromArray(result, input.shape, "f32");
}

// relu: max(0, x)
function kernelRelu(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [input] = inputs;
  if (!input) throw new Error("relu requires 1 input");
  const data = asF32(input);
  const result = new Float32Array(input.elementCount);
  for (let i = 0; i < input.elementCount; i++) result[i] = Math.max(0, data[i] ?? 0);
  return tk.fromArray(result, input.shape, "f32");
}

// gelu: x * Φ(x) approximated via tanh: 0.5 * x * (1 + tanh(√(2/π) * (x + 0.044715 * x³)))
function kernelGelu(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [input] = inputs;
  if (!input) throw new Error("gelu requires 1 input");
  const data = asF32(input);
  const result = new Float32Array(input.elementCount);
  const SQRT_2_OVER_PI = Math.sqrt(2 / Math.PI);
  for (let i = 0; i < input.elementCount; i++) {
    const x = data[i] ?? 0;
    const inner = SQRT_2_OVER_PI * (x + 0.044715 * x * x * x);
    result[i] = 0.5 * x * (1 + Math.tanh(inner));
  }
  return tk.fromArray(result, input.shape, "f32");
}

// layernorm: normalize last dimension, optional scale/shift via params
function kernelLayernorm(
  inputs: readonly Tensor[],
  params: Readonly<Record<string, number>>,
  tk: TensorKernelApi,
): Tensor {
  const [input] = inputs;
  if (!input) throw new Error("layernorm requires 1 input");

  const eps = params["eps"] ?? 1e-5;
  const data = asF32(input);
  const lastDim = input.shape[input.shape.length - 1] ?? 1;
  const batchSize = input.elementCount / lastDim;
  const result = new Float32Array(input.elementCount);

  for (let b = 0; b < batchSize; b++) {
    const offset = b * lastDim;

    let mean = 0;
    for (let i = 0; i < lastDim; i++) mean += data[offset + i] ?? 0;
    mean /= lastDim;

    let variance = 0;
    for (let i = 0; i < lastDim; i++) {
      const diff = (data[offset + i] ?? 0) - mean;
      variance += diff * diff;
    }
    variance /= lastDim;

    const invStd = 1 / Math.sqrt(variance + eps);
    for (let i = 0; i < lastDim; i++) {
      result[offset + i] = ((data[offset + i] ?? 0) - mean) * invStd;
    }
  }

  return tk.fromArray(result, input.shape, "f32");
}

// elementwise_add: a + b (shapes must match)
function kernelElementwiseAdd(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [a, b] = inputs;
  if (!a || !b) throw new Error("elementwise_add requires 2 inputs");
  if (a.elementCount !== b.elementCount) {
    throw new Error(`elementwise_add shape mismatch: ${a.elementCount} vs ${b.elementCount} elements`);
  }
  const aData = asF32(a);
  const bData = asF32(b);
  const result = new Float32Array(a.elementCount);
  for (let i = 0; i < a.elementCount; i++) result[i] = (aData[i] ?? 0) + (bData[i] ?? 0);
  return tk.fromArray(result, a.shape, "f32");
}

// elementwise_mul: a * b (shapes must match)
function kernelElementwiseMul(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [a, b] = inputs;
  if (!a || !b) throw new Error("elementwise_mul requires 2 inputs");
  if (a.elementCount !== b.elementCount) {
    throw new Error(`elementwise_mul shape mismatch: ${a.elementCount} vs ${b.elementCount} elements`);
  }
  const aData = asF32(a);
  const bData = asF32(b);
  const result = new Float32Array(a.elementCount);
  for (let i = 0; i < a.elementCount; i++) result[i] = (aData[i] ?? 0) * (bData[i] ?? 0);
  return tk.fromArray(result, a.shape, "f32");
}

// transpose: swap last two dimensions of a 2D or higher tensor
function kernelTranspose(inputs: readonly Tensor[], tk: TensorKernelApi): Tensor {
  const [input] = inputs;
  if (!input) throw new Error("transpose requires 1 input");
  if (input.shape.length < 2) throw new Error("transpose requires at least 2D tensor");

  const shape = [...input.shape];
  const rows = shape[shape.length - 2]!;
  const cols = shape[shape.length - 1]!;
  const batchSize = input.elementCount / (rows * cols);

  const data = asF32(input);
  const result = new Float32Array(input.elementCount);

  for (let b = 0; b < batchSize; b++) {
    const batchOffset = b * rows * cols;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        result[batchOffset + c * rows + r] = data[batchOffset + r * cols + c] ?? 0;
      }
    }
  }

  const newShape = [...shape.slice(0, -2), cols, rows];
  return tk.fromArray(result, newShape, "f32");
}

// ── Supported kernel registry ─────────────────────────────────────────────────

const SUPPORTED_KERNELS: readonly FallbackKernelId[] = [
  "matmul",
  "softmax",
  "relu",
  "gelu",
  "layernorm",
  "elementwise_add",
  "elementwise_mul",
  "transpose",
];

// ── Factory ───────────────────────────────────────────────────────────────────

export function createWasmFallbackEngine(tensorKernel: TensorKernelApi): WasmFallbackEngineApi {
  return {
    async execute({ kernelId, inputs, params = {} }) {
      const t0 = Date.now();
      let output: Tensor;

      switch (kernelId) {
        case "matmul":         output = kernelMatmul(inputs, tensorKernel); break;
        case "softmax":        output = kernelSoftmax(inputs, tensorKernel); break;
        case "relu":           output = kernelRelu(inputs, tensorKernel); break;
        case "gelu":           output = kernelGelu(inputs, tensorKernel); break;
        case "layernorm":      output = kernelLayernorm(inputs, params, tensorKernel); break;
        case "elementwise_add": output = kernelElementwiseAdd(inputs, tensorKernel); break;
        case "elementwise_mul": output = kernelElementwiseMul(inputs, tensorKernel); break;
        case "transpose":      output = kernelTranspose(inputs, tensorKernel); break;
        default: {
          const exhaustive: never = kernelId;
          throw new Error(`Unsupported fallback kernel: ${exhaustive}`);
        }
      }

      return {
        output,
        kernelId,
        durationMs: Date.now() - t0,
        backend: "cpu",
      };
    },

    isKernelSupported(kernelId) {
      return (SUPPORTED_KERNELS as readonly string[]).includes(kernelId);
    },

    getSupportedKernels() {
      return SUPPORTED_KERNELS;
    },
  };
}
