# ADR 0005: The SDK carries out decisions, it does not make them

Date: 2026-12-01. Status: accepted.

## Context

The site says the policy engine runs in-process. Evaluating Cedar inside the
SDK would remove a network hop.

## Decision

In Phase 1 the backend evaluates policy. The SDK sends the request, then
carries out the answer. "In-process" means inside the backend process, with
no separate policy service.

## Why

- Limits need shared state. A spending cap cannot be enforced by a process
  that only sees its own calls.
- One place decides, so one place is audited.
- Local evaluation needs policy distribution, revocation and a tamper story.
  Those belong with the gateway in Phase 2.

## Consequences

- Each guarded action costs one round trip. The under-10 ms target on the
  site is a target for the gateway path, not for Phase 1.
- The SDK stays small and has no dependencies, which makes it easy to trust
  and to port to Python.
