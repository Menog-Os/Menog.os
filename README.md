# Menog OS

Menog OS is a local-first, observable, federated, zero-trust, compliance-ready, WebGPU-accelerated agentic runtime operating system for local AI agents, secure mesh communication, event-ledger auditing, visual runtime worlds, and European digital sovereignty.

This repository is the Phase 1 open-core foundation. It establishes the monorepo, core runtime boundaries, legal model, contribution process, security posture, and CI scaffolding for a public development line with commercial extensions.

## Phase 1 Scope

- Local-first runtime daemon and dashboard.
- Agent kernel with lifecycle and registry primitives.
- Event bus and immutable audit event patterns.
- Policy engine and capability security foundation.
- Local store interfaces for state, memory, and auditability.
- PrismML/Bonsai, Pi-Agent, Supertonic, and WebGPU adapter boundaries.
- Compliance-ready documentation for governance, licensing, and security.

## Repository Layout

```text
apps/
  dashboard/        Local runtime dashboard.
  runtime-daemon/   Local runtime process and HTTP API.
packages/
  runtime-core/       Runtime orchestration.
  agent-kernel/       Agent lifecycle and registry.
  event-bus/          Runtime event publishing and subscription.
  policy-engine/      Policy evaluation and audit hooks.
  local-store/        Local persistence primitives.
  shared-types/       Shared contracts.
  prismml-runtime/    PrismML/Bonsai runtime boundary.
  pi-agent-bridge/    Pi-Agent SDK bridge.
  supertonic-adapter/ Supertonic TTS adapter.
  webgpu-ai-runtime/  WebGPU-ready AI runtime adapter.
docs/                 Architecture, phases, licensing, compliance, development.
```

## Development

```bash
pnpm install
pnpm phase1:check
pnpm phase1:dev
```

Menog OS is designed for localhost-first development. Cloud dependencies must be optional, explicit, and policy-governed.

## Licensing

The open-core repository is licensed under Apache-2.0. Commercial features, hosted services, proprietary connectors, enterprise policy packs, and closed-source product modules are governed by `LICENSE-COMMERCIAL.md`.
