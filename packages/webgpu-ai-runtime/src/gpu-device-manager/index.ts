// WebGPU capability detection with graceful CPU fallback.
// Works in Node.js (navigator absent → "cpu" backend) and browser WebGPU environments.
// WebGPU types are defined inline to avoid requiring the DOM lib.

// ── Minimal inline WebGPU surface types ───────────────────────────────────────

interface WgpuLimits {
  readonly maxBufferSize: number;
  readonly maxComputeWorkgroupSizeX: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly maxStorageBufferBindingSize: number;
}

interface WgpuAdapterInfo {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
}

interface WgpuFeatures {
  has(feature: string): boolean;
}

interface WgpuAdapter {
  readonly name?: string;
  readonly info?: WgpuAdapterInfo;
  readonly limits: WgpuLimits;
  readonly features: WgpuFeatures;
  requestDevice(descriptor?: { requiredFeatures?: string[] }): Promise<WgpuDevice>;
}

interface WgpuDevice {
  readonly limits: WgpuLimits;
  readonly features: WgpuFeatures;
  destroy(): void;
  lost: Promise<{ reason: string; message: string }>;
}

interface WgpuNavigator {
  requestAdapter(
    options?: { powerPreference?: "low-power" | "high-performance" },
  ): Promise<WgpuAdapter | null>;
}

// ── Backend type ──────────────────────────────────────────────────────────────

export type GpuBackend = "webgpu" | "cpu";

// ── Capabilities ──────────────────────────────────────────────────────────────

export interface GpuCapabilities {
  readonly backend: GpuBackend;
  readonly adapterName: string | null;
  readonly adapterVendor: string | null;
  readonly maxBufferSize: number;
  readonly maxComputeWorkgroupSizeX: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly supportsF16: boolean;
  readonly features: readonly string[];
  readonly detectedAt: number;
}

// ── Device handle ─────────────────────────────────────────────────────────────

export interface GpuDeviceHandle {
  readonly id: string;
  readonly capabilities: GpuCapabilities;
  readonly nativeDevice: unknown; // WgpuDevice | null — typed as unknown to avoid DOM coupling
  readonly isGpu: boolean;
}

// ── API ───────────────────────────────────────────────────────────────────────

export interface GpuDeviceManagerApi {
  detect(): Promise<GpuCapabilities>;
  acquire(): Promise<GpuDeviceHandle>;
  release(): Promise<void>;
  getCapabilities(): GpuCapabilities | null;
  getCurrentHandle(): GpuDeviceHandle | null;
  isWebGpuAvailable(): boolean;
}

// ── CPU fallback capabilities ─────────────────────────────────────────────────

function cpuCapabilities(): GpuCapabilities {
  return {
    backend: "cpu",
    adapterName: null,
    adapterVendor: null,
    maxBufferSize: 2 ** 31 - 1, // 2 GB practical limit
    maxComputeWorkgroupSizeX: 1,
    maxComputeWorkgroupsPerDimension: 65535,
    supportsF16: false,
    features: [],
    detectedAt: Date.now(),
  };
}

// ── WebGPU navigator access (safe for Node.js) ────────────────────────────────

function getGpuNavigator(): WgpuNavigator | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const nav = g["navigator"] as Record<string, unknown> | undefined;
    return (nav?.["gpu"] as WgpuNavigator) ?? null;
  } catch {
    return null;
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createGpuDeviceManager(): GpuDeviceManagerApi {
  let capabilities: GpuCapabilities | null = null;
  let currentHandle: GpuDeviceHandle | null = null;
  let nativeDevice: WgpuDevice | null = null;

  async function detectWebGpu(): Promise<GpuCapabilities> {
    const gpu = getGpuNavigator();
    if (!gpu) return cpuCapabilities();

    let adapter: WgpuAdapter | null = null;
    try {
      adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    } catch {
      return cpuCapabilities();
    }

    if (!adapter) return cpuCapabilities();

    const knownFeatures = [
      "shader-f16",
      "timestamp-query",
      "indirect-first-instance",
      "depth-clip-control",
      "depth32float-stencil8",
      "texture-compression-bc",
      "texture-compression-etc2",
      "texture-compression-astc",
    ];

    const supportedFeatures = knownFeatures.filter((f) => adapter!.features.has(f));
    const limits = adapter.limits;
    const info = adapter.info;

    return {
      backend: "webgpu",
      adapterName: adapter.name ?? info?.device ?? "WebGPU Adapter",
      adapterVendor: info?.vendor ?? null,
      maxBufferSize: limits.maxBufferSize,
      maxComputeWorkgroupSizeX: limits.maxComputeWorkgroupSizeX,
      maxComputeWorkgroupsPerDimension: limits.maxComputeWorkgroupsPerDimension,
      supportsF16: adapter.features.has("shader-f16"),
      features: supportedFeatures,
      detectedAt: Date.now(),
    };
  }

  return {
    async detect() {
      capabilities = await detectWebGpu();
      return capabilities;
    },

    async acquire() {
      if (!capabilities) capabilities = await detectWebGpu();

      // CPU path — no native device needed
      if (capabilities.backend === "cpu") {
        const handle: GpuDeviceHandle = {
          id: "cpu-0",
          capabilities,
          nativeDevice: null,
          isGpu: false,
        };
        currentHandle = handle;
        return handle;
      }

      // WebGPU path — request an actual GPUDevice
      const gpu = getGpuNavigator()!;
      const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) {
        // Adapter lost between detect and acquire — fall back
        capabilities = cpuCapabilities();
        const handle: GpuDeviceHandle = {
          id: "cpu-0",
          capabilities,
          nativeDevice: null,
          isGpu: false,
        };
        currentHandle = handle;
        return handle;
      }

      const requiredFeatures = capabilities.supportsF16 ? ["shader-f16"] : [];
      const device = await adapter.requestDevice({ requiredFeatures });

      // Handle unexpected device loss
      device.lost.then((info) => {
        if (nativeDevice === device) {
          nativeDevice = null;
          capabilities = cpuCapabilities();
          currentHandle = null;
        }
        console.warn(`[gpu-device-manager] Device lost: ${info.reason} — ${info.message}`);
      }).catch(() => {});

      nativeDevice = device;

      const handle: GpuDeviceHandle = {
        id: "webgpu-0",
        capabilities,
        nativeDevice: device,
        isGpu: true,
      };
      currentHandle = handle;
      return handle;
    },

    async release() {
      if (nativeDevice) {
        try { nativeDevice.destroy(); } catch { /* ignore */ }
        nativeDevice = null;
      }
      currentHandle = null;
    },

    getCapabilities() {
      return capabilities;
    },

    getCurrentHandle() {
      return currentHandle;
    },

    isWebGpuAvailable() {
      if (capabilities) return capabilities.backend === "webgpu";
      return getGpuNavigator() !== null;
    },
  };
}
