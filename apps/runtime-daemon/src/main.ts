/**
 * How to run:
 *   pnpm --filter runtime-daemon dev
 */

import { createEventBus } from "@menog-os/event-bus";
import { createAgentRegistry } from "@menog-os/agent-kernel";
import { createPolicyEngine } from "@menog-os/policy-engine";
import { createLocalStore, createAuditLog } from "@menog-os/local-store";
import { createMenogOSRuntime } from "@menog-os/runtime-core";
import {
  createDefaultBonsaiProvider,
  createModelProviderRouter,
  createHealthMonitor,
  PROVIDER_DEFAULTS,
} from "@menog-os/ai-provider";
import { createBonsaiModelRegistry } from "@menog-os/bonsai-model-registry";
import { createPiAgentBridge } from "@menog-os/pi-agent-bridge";
import { createLocalTtsRuntime } from "@menog-os/supertonic-adapter";
import { createWebGpuAiRuntime } from "@menog-os/webgpu-ai-runtime";
import { createBonsaiContextMemory } from "@menog-os/bonsai-context-memory";
import { createAiComplianceEngine } from "@menog-os/ai-compliance-engine";
import { createFederatedAiNetwork } from "@menog-os/federated-ai-network";
import { buildApp } from "./app.ts";

const HOST = "127.0.0.1";
const PORT = 7700;

const bus = createEventBus();
const agentRegistry = createAgentRegistry({ bus });
const policyEngine = createPolicyEngine({ bus });
const store = createLocalStore({ bus });
const auditLog = createAuditLog({
  store,
  bus,
  secret: process.env["MENOG_OS_SECRET"] ?? "dev-secret",
});

const runtime = createMenogOSRuntime({
  eventBus: bus,
  localStore: store,
  policyEngine,
  agentRegistry,
});

const bonsaiProvider = createDefaultBonsaiProvider({ bus });
const aiRouter = createModelProviderRouter({ bus });
aiRouter.addProvider(bonsaiProvider, PROVIDER_DEFAULTS["prismml-bonsai"]?.meta);
const healthMonitor = createHealthMonitor({ bus });
healthMonitor.addProvider(bonsaiProvider);

const modelRegistry = createBonsaiModelRegistry({ bus, policyEngine });

const piAgentBridge = createPiAgentBridge({
  bus,
  policyEngine,
  aiRouter,
  agentRegistry,
});

const ttsRuntime = createLocalTtsRuntime({
  bus,
  policyEngine,
  baseUrl: process.env["SUPERTONIC_URL"] ?? "http://localhost:9200",
});

const gpuRuntime = createWebGpuAiRuntime({ bus, policyEngine });

const contextMemory = createBonsaiContextMemory({ bus, policyEngine });

const complianceEngine = createAiComplianceEngine({ bus });

const federatedNetwork = createFederatedAiNetwork({
  bus,
  localPeerName: process.env["MENOG_OS_NODE_NAME"] ?? "menog-os-node",
  enabled: process.env["FEDERATION_ENABLED"] === "true",
});

const app = buildApp({
  runtime,
  agentRegistry,
  policyEngine,
  auditLog,
  store,
  bus,
  port: PORT,
  aiRuntime: { router: aiRouter, healthMonitor, modelRegistry, piAgentBridge, ttsRuntime, gpuRuntime, contextMemory, complianceEngine, federatedNetwork },
});

async function main(): Promise<void> {
  await runtime.boot();
  healthMonitor.start();
  await bonsaiProvider.boot();
  await ttsRuntime.boot();
  await gpuRuntime.boot();
  await contextMemory.boot();
  await complianceEngine.boot();
  await federatedNetwork.boot();
  await app.listen({ host: HOST, port: PORT });
  console.log(`Menog OS runtime daemon listening on http://${HOST}:${PORT}`);
}

main().catch((err) => {
  console.error("Fatal boot error:", err);
  process.exit(1);
});
