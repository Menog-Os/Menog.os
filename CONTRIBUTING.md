# Contributing

Thank you for helping build Menog OS.

## Principles

- Local-first by default.
- Observable behavior over hidden magic.
- Explicit capabilities for agent actions.
- Policy-governed integrations.
- Compliance and auditability as product primitives.
- Small, reviewable changes.

## Workflow

1. Open an issue for architectural or behavioral changes.
2. Keep pull requests focused on one concern.
3. Add or update tests when behavior changes.
4. Run `pnpm phase1:check` before requesting review.
5. Document new public APIs in `docs/development/` or package README files.

## Commit Style

Use concise imperative commit messages, for example:

```text
Add event bus audit metadata
```
