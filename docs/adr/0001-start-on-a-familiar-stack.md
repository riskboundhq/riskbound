# ADR 0001: Start on a familiar stack

Date: 2026-12-01. Status: accepted.

## Context

The first plan named a Rust gateway, Kubernetes, Kafka, ClickHouse and
SageMaker. The team is small and has no customers yet. The team already
runs services on NestJS, Drizzle, Postgres and Redis, and knows how to ship
on them.

## Decision

Build Phase 1 on NestJS, TypeScript, Drizzle, PostgreSQL, Redis and Vitest,
in one repo: the backend at the top level, the SDK in `sdk/`, the docs in `docs/`.
The SDK moves to its own repo when it is published.

## Consequences

- A partner can be live sooner, on tools the team already operates.
- Each heavier tool needs a stated trigger and a measurement before it is
  adopted.
- The API sits in the path of every action, so its availability matters
  more than for most services. ADR 0008 says how production starts and
  when that changes.
