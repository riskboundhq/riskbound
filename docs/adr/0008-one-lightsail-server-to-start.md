# ADR 0008: One Lightsail server to start

Date: 2026-12-01. Status: accepted. Replaces the AWS layout in the first
version of `docs/deployment.md` (ECS Fargate, Aurora, ElastiCache, KMS),
which was written as CDK code and never applied. That code is not in this
repository.

## Context

The CDK layout was built for load and availability we do not have yet. It
needed a VPC, NAT, a load balancer, a database cluster and a cache cluster
before the first request, at roughly $150 to $300 a month, and a lot to
learn and run. The team already runs other services on one Lightsail box
with Docker Compose, and knows that setup.

Riskbound has no design partner in production yet. Phase 1 is done when one
partner runs one real action behind the guard.

## Decision

- **One Lightsail instance** in an AWS account of its own, shared with no
  other product.
- **Docker Compose** runs the API, the gateway (optional), Postgres and
  Redis. Postgres and Redis run in containers with named volumes and have no
  host port. The API and gateway listen on 127.0.0.1 only.
- **Caddy** on the host terminates TLS and forwards to them.
- **Two environments on the box**, production and staging, in
  `/opt/riskbound-<environment>`, kept apart by compose project name and port.
- **Configuration is a `.env` per environment**, written by the deploy
  workflow from GitHub environment secrets on every deploy.
- **Images are built by GitHub Actions** and pushed to GHCR, tagged with the
  commit. The workflow deploys over SSH: pull, migrate, start, wait for health.
- **Evidence is signed with a local Ed25519 key** from `.env`
  (`EVIDENCE_SIGNER=local`). Production still refuses to start unsigned.

## Why

- **A setup the team already runs.** One deploy pattern for the team to know.
- **Cheap and small.** One instance, about $20 to $40 a month.
- **Nothing here is locked in.** The code reads one `DATABASE_URL`, one
  `REDIS_URL` and one signer setting. Moving to managed Postgres or KMS is a
  configuration change and a data move, not a rewrite.

## Consequences, stated plainly

- **One machine is one point of failure.** If the instance or its disk dies,
  Riskbound is down until it is restored, and every agent behind the guard is
  blocked (fail closed). Recovery is from a Lightsail snapshot or a nightly
  `pg_dump` (`deploy/backup.sh`), so up to a day of decisions can be lost.
  Partners must hear this before they put a production action behind it.
- **The signing key sits on the server.** Anyone with root on the box, or
  with access to the GitHub environment secrets, can read the key and sign
  events that verify. The hash chain still shows edits to past events, but
  it cannot tell a forged new event from a real one. KMS signing (ADR 0007)
  removes this: the key never leaves KMS. Move to it before an outside party
  relies on the record (Phase 3 done-when).
- **Postgres is ours to run.** Upgrades, disk space and backups are on us.
  Lightsail automatic snapshots must be on.
- **The gateway's latency target is measured on this box.** If it misses,
  that is the evidence the architecture notes ask for before moving.

## When to move

Move a piece when one of these happens, not before:

- A partner needs an availability promise one box cannot keep: managed
  Postgres with a standby, two app instances behind a load balancer.
- An outside party will rely on the evidence: KMS signing.
- Load or latency measured on the box misses the target.
