/**
 * Phase 2+ extension-point interfaces.
 * These are marker interfaces only — no implementation in Phase 1.
 * They exist so Phase 2 contributors have a stable contract to implement against.
 */

/** @phase 2 — Multi-node mesh networking provider */
export interface MeshProvider {}

/** @phase 2 — Local LLM provider (Ollama, llama.cpp, etc.) */
export interface LlmProvider {}

/** @phase 2 — WebGPU compute acceleration provider */
export interface GpuProvider {}

/** @phase 2 — Compliance policy plug-in (intercepts policy-engine decisions) */
export interface ComplianceProvider {}
