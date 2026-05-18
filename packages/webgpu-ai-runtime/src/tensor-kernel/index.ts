// Core tensor abstraction — no external dependencies.
// All compute sub-systems pass Tensor values across boundaries.

// ── Dtype ─────────────────────────────────────────────────────────────────────

export type TensorDtype = "f32" | "f16" | "i32" | "u32" | "u8";

// ── Buffer union ──────────────────────────────────────────────────────────────
// f16 is stored as Uint16Array (raw bits); conversion is left to the kernel.

export type TensorBuffer = Float32Array | Uint16Array | Int32Array | Uint32Array | Uint8Array;

// ── Shape ─────────────────────────────────────────────────────────────────────

export type TensorShape = readonly number[];

// ── Tensor ────────────────────────────────────────────────────────────────────

export interface Tensor {
  readonly id: string;
  readonly shape: TensorShape;
  readonly dtype: TensorDtype;
  readonly data: TensorBuffer;
  readonly elementCount: number;
  readonly byteLength: number;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface TensorKernelApi {
  create(shape: TensorShape, dtype: TensorDtype, data?: ArrayLike<number>): Tensor;
  zeros(shape: TensorShape, dtype?: TensorDtype): Tensor;
  ones(shape: TensorShape, dtype?: TensorDtype): Tensor;
  fromArray(data: ArrayLike<number>, shape: TensorShape, dtype?: TensorDtype): Tensor;
  reshape(tensor: Tensor, newShape: TensorShape): Tensor;
  elementCount(shape: TensorShape): number;
  bytesFor(elementCount: number, dtype: TensorDtype): number;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const BYTES_PER_ELEMENT: Record<TensorDtype, number> = {
  f32: 4,
  f16: 2,
  i32: 4,
  u32: 4,
  u8: 1,
};

// ── Internal helpers ──────────────────────────────────────────────────────────

let _idCounter = 0;

function genId(): string {
  return `tns-${Date.now()}-${++_idCounter}`;
}

function countElements(shape: TensorShape): number {
  if (shape.length === 0) return 1;
  let n = 1;
  for (const d of shape) n *= d;
  return n;
}

function allocBuffer(dtype: TensorDtype, n: number): TensorBuffer {
  switch (dtype) {
    case "f32": return new Float32Array(n);
    case "f16": return new Uint16Array(n);
    case "i32": return new Int32Array(n);
    case "u32": return new Uint32Array(n);
    case "u8":  return new Uint8Array(n);
  }
}

function fillBuffer(buf: TensorBuffer, src: ArrayLike<number>): void {
  for (let i = 0; i < src.length; i++) (buf as Float32Array)[i] = (src as number[])[i] ?? 0;
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createTensorKernel(): TensorKernelApi {
  function create(shape: TensorShape, dtype: TensorDtype, data?: ArrayLike<number>): Tensor {
    const n = countElements(shape);
    const buf = allocBuffer(dtype, n);
    if (data) fillBuffer(buf, data);
    return Object.freeze({
      id: genId(),
      shape,
      dtype,
      data: buf,
      elementCount: n,
      byteLength: n * BYTES_PER_ELEMENT[dtype],
    });
  }

  return {
    create,

    zeros(shape, dtype = "f32") {
      return create(shape, dtype);
    },

    ones(shape, dtype = "f32") {
      const n = countElements(shape);
      const buf = allocBuffer(dtype, n);
      (buf as Float32Array).fill(1);
      return Object.freeze({
        id: genId(),
        shape,
        dtype,
        data: buf,
        elementCount: n,
        byteLength: n * BYTES_PER_ELEMENT[dtype],
      });
    },

    fromArray(data, shape, dtype = "f32") {
      return create(shape, dtype, data);
    },

    reshape(tensor, newShape) {
      const newCount = countElements(newShape);
      if (newCount !== tensor.elementCount) {
        throw new Error(
          `reshape: element count mismatch — [${tensor.shape}] has ${tensor.elementCount} elements, [${newShape}] requires ${newCount}`,
        );
      }
      return Object.freeze({ ...tensor, id: genId(), shape: newShape });
    },

    elementCount(shape) {
      return countElements(shape);
    },

    bytesFor(n, dtype) {
      return n * BYTES_PER_ELEMENT[dtype];
    },
  };
}
