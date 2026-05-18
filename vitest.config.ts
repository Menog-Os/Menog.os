import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Resolve workspace packages to their TypeScript source so tests run
// without requiring a prior build step.
const r = (p: string) => resolve(import.meta.dirname, p);

export default defineConfig({
  plugins: [react()],
  test: {
    include: [
      "packages/*/src/__tests__/**/*.test.ts",
      "packages/*/src/**/__tests__/**/*.test.ts",
      "apps/runtime-daemon/src/__tests__/**/*.test.ts",
      "apps/dashboard/src/__tests__/**/*.test.tsx",
    ],
    environment: "node",
    environmentMatchGlobs: [
      ["apps/dashboard/**", "jsdom"],
    ],
    setupFiles: ["./vitest.setup.ts"],
    reporters: ["verbose"],
  },
  resolve: {
    alias: {
      "@menog-os/shared-types": r("packages/shared-types/src/index.ts"),
      "@menog-os/event-bus": r("packages/event-bus/src/index.ts"),
      "@menog-os/local-store": r("packages/local-store/src/index.ts"),
      "@menog-os/policy-engine": r("packages/policy-engine/src/index.ts"),
      "@menog-os/agent-kernel": r("packages/agent-kernel/src/index.ts"),
      "@menog-os/runtime-core": r("packages/runtime-core/src/index.ts"),
      "@menog-os/ai-provider": r("packages/ai-provider/src/index.ts"),
      "@menog-os/model-registry": r("packages/model-registry/src/index.ts"),
      "@menog-os/bonsai-model-registry": r("packages/bonsai-model-registry/src/index.ts"),
      "@menog-os/pi-agent-bridge": r("packages/pi-agent-bridge/src/index.ts"),
      "@menog-os/supertonic-adapter": r("packages/supertonic-adapter/src/index.ts"),
      "@menog-os/webgpu-ai-runtime": r("packages/webgpu-ai-runtime/src/index.ts"),
      "@menog-os/bonsai-context-memory": r("packages/bonsai-context-memory/src/index.ts"),
      "@menog-os/ai-compliance-engine": r("packages/ai-compliance-engine/src/index.ts"),
      "@menog-os/federated-ai-network": r("packages/federated-ai-network/src/index.ts"),
      "@menog-os/ai-runtime-dashboard": r("packages/ai-runtime-dashboard/src/index.ts"),
      "@menog-os/prismml-runtime": r("packages/prismml-runtime/src/index.ts"),
    },
  },
});
