# Architecture Overview

Menog OS is organized as a local-first runtime with explicit package boundaries:

- `runtime-core` orchestrates local runtime lifecycle.
- `agent-kernel` manages agent registration and execution primitives.
- `event-bus` publishes observable runtime events.
- `policy-engine` evaluates capabilities and policy decisions.
- `local-store` persists local runtime state and audit records.
- `shared-types` owns cross-package contracts.
- Adapter packages connect PrismML/Bonsai, Pi-Agent, Supertonic, and WebGPU execution without making those services mandatory.

Network, GPU, model, TTS, and federation features must be observable and policy-governed.
