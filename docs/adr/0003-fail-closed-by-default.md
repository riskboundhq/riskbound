# ADR 0003: Fail closed by default

Date: 2026-12-01. Status: accepted.

## Decision

When Riskbound cannot produce a clear `allow`, the action does not run. This
applies in the backend (unknown agent, no active policy, policy error, limit
lookup error, expired approval) and in the SDK (timeout, network error, bad
response).

A guard can opt in to fail-open. The SDK reports that choice so it shows up
in the record.

## Why

A control that lets everything through when it breaks is not a control. For
actions that move money, a stopped refund is a support ticket. An unchecked
one is a loss.

## Consequences

- Riskbound's availability becomes the customer's availability for guarded
  actions. That is why hosting is multi-zone from the first partner, and why
  the SDK timeout is short and configurable.
- Fail-open exists because some actions are cheaper to allow than to block.
  It is a per-guard choice, never a global default.
