# ADR 0009: Seal evidence to S3 Object Lock

Date: 2026-12-01. Status: accepted.

## Context

ADR 0004 chains every tenant's events, and ADR 0007 signs each one. Together
they catch an event that was edited, reordered or re-signed with the wrong
key. They do not catch the newest events being deleted. A shorter chain is
still a valid chain, and every signature in it still checks out. They also
do not catch someone who holds both the database and the signing key: they
can rewrite history and sign it again.

Both gaps close once a copy of the log sits somewhere nobody, including us,
can change or delete. S3 Object Lock in compliance mode is that place: until
the retain-until date, no user, role or account root can delete or overwrite
a locked object version.

The second gap matters more since ADR 0008. Production runs on one server
with the evidence signing key in that server's `.env`. With a local key and
no sealing off the server, someone with full access to the server can
rewrite the history and sign it again, and every check in this repo will
pass. Signing then proves only that the record came from that server, not
that it was not changed. Sealing to a write-once store off the server, such
as S3 Object Lock, is what closes this. It is optional and can be turned on
later by config, with no code change.

## Decision

### What is sealed

On a schedule, each tenant's events that are not sealed yet are written as
one object to the evidence bucket. The object is JSON lines: a header (format
`riskbound-evidence-seal-v1`, tenant, first and last seq, event count, the
hash before the first event, the hash of the last event), then one line per
event in the same shape as the export. Nothing in it depends on the time it
was written, so the same events always make the same bytes.

Object keys are `<prefix><tenant id>/<first seq>-<last seq>.jsonl`, both
numbers padded to 12 digits, so a tenant's newest seal is the last key under
its prefix. One object holds at most `EVIDENCE_SEAL_MAX_EVENTS` events
(10,000 by default); a longer backlog becomes several objects in one run.

Each seal is recorded in a new table, `evidence_seals`: tenant, first and
last seq, event count, previous hash, last hash, store, bucket, object key,
version id, the object's SHA-256 (base64, as S3 reports `ChecksumSHA256`),
retain-until date. Like `events`, it is append-only.

### How it is written

`SealStore` is a port with three operations: put once, get a version, list
every version under a prefix. Three implementations:

| Store | Config | For |
|---|---|---|
| `S3SealStore` | `EVIDENCE_SEALER=s3`, `EVIDENCE_BUCKET`, optional `EVIDENCE_S3_ENDPOINT` | Real protection: an AWS bucket, or any S3-compatible store with Object Lock in compliance mode |
| `LocalDirectorySealStore` | `EVIDENCE_SEALER=local`, `EVIDENCE_SEAL_DIR` | Development. Writes each file once and makes it read-only. On the same server as the database it adds no protection against that server's admin |
| `InMemorySealStore` | tests only | Tests |

Sealing is optional in every environment, production included, and
`EVIDENCE_SEALER=none` is the default. With `none`, nothing is sealed and
verify says so honestly: `seals.enabled` is false and every event is
reported under `seals.unsealed`. That is not a failure, because nothing was
promised. It is also not protection: see the paragraph on ADR 0008 above.

The S3 store calls `PutObject` with `ObjectLockMode: COMPLIANCE`,
`ObjectLockRetainUntilDate` (now plus `EVIDENCE_SEAL_RETENTION_DAYS`, 2557 by
default: seven years), `ChecksumAlgorithm: SHA256` with our own
`ChecksumSHA256`, and `IfNoneMatch: "*"`. S3 requires a checksum or
Content-MD5 on any upload with a retention period, and with our own SHA-256
it refuses the upload if the bytes it received differ from the bytes we
hashed. `IfNoneMatch` turns a second write to the same key into a 412; the
store then reads the object back and accepts it only if it holds the same
bytes, which is what a retry after a lost record looks like. A response
without a version id is an error: Object Lock needs a versioned bucket.
Checked against `@aws-sdk/client-s3` 3.1183 and tested against MinIO with
Object Lock (compliance retention set, deleting the version refused, a
mismatched checksum refused).

### When it runs

A timer in each API process runs sealing every
`EVIDENCE_SEAL_INTERVAL_SECONDS` (300 by default, 0 turns it off). An admin
can seal now with `POST /v1/events/seal`. Each tenant is sealed inside a
transaction that holds a transaction advisory lock for that tenant, taken
with `pg_try_advisory_xact_lock`. A second server finds the lock taken and
skips the tenant until its next run, so two servers never write the same
range.

Sealing reads events and never locks the tenant row, so decisions never wait
for it. It holds one database connection while the S3 call runs (cut off
after 10 seconds).

Before writing, sealing checks that the batch continues the chain from the
last seal and that every hash recomputes. If not, it refuses: sealing a
tampered chain would put the tampering beyond anyone's reach.

### When it fails

A failure is never silent. It is logged, recorded per tenant in
`evidence_seal_status` (attempt time, failures in a row, the error, when the
next attempt is due), shown by `GET /v1/events/seals` and in the `seals`
part of `GET /v1/events/verify`, and marked on the `riskbound.seal` span.
The schedule retries after 60 seconds, doubling each time up to an hour.
`POST /v1/events/seal` answers `503 seal_failed`.

A failed seal does not block decisions. The events it did not seal stay in
the database, signed, and the next run seals them. This is the opposite of
signing (ADR 0007), on purpose: a signature has to exist when the event is
written, or there is a window where it can never be added. A seal can be
added later without losing anything, so an S3 outage should not stop every
agent.

### How verify uses the seals

`GET /v1/events/verify` now also compares the log with its seals:

1. The seal records follow on from each other from event 1.
2. For each record, the event at its last seq is still in the database with
   the same hash. Deleted events are `sealed_events_missing`, at the first
   missing seq.
3. The store lists every version under the tenant's prefix. A record whose
   object or version is not there is `seal_object_missing`. An object with no
   record is `seal_record_missing`: someone deleted the record. A key with two
   versions of different content is `seal_object_mismatch`. Delete markers
   are ignored: they hide an object, they do not remove it.
4. The newest object is read, its checksum compared with the record, its own
   chain checked, and every event in it compared with the database, field
   for field. So is every object whose record no longer matches. The first
   event that differs is `sealed_event_changed`.
5. Events after the last seal are reported under `seals.unsealed`. That is
   not a failure.
6. If the store cannot be read, the result is `seal_store_unavailable` and
   `ok` is false: we cannot say the log is complete.

The newest object pins every event before it, because each hash covers the
one before. That is why reading it, and not every object, is enough to catch
any rewrite of sealed events once the chain itself checks out.

A seal problem sets `ok`, `brokenAtSeq` and `problem` only if the chain and
signatures were fine. Every seal problem is listed in `seals.findings`.

The export header lists every seal record. `scripts/verify-evidence.ts`
checks the export against that list, and against seal objects the auditor
downloads from the bucket and passes with `--seal`. The objects are the part
that does not depend on trusting us.

## Why

- **One object per batch, not per event.** Per-event puts would add an S3
  call to every decision, or a queue to maintain. A batch every few minutes
  is cheap and bounds what can be lost without trace to the last few
  minutes.
- **Seal after commit, not inside the transaction.** S3 latency and outages
  stay off the decision path. The cost is the unsealed tail, which verify
  reports.
- **Compliance mode, not governance.** Governance mode can be lifted by a
  role with `s3:BypassGovernanceRetention`. Evidence an insurer relies on
  must not depend on our own permissions.
- **Deterministic objects.** A retry writes the same bytes, so it is safe,
  and anyone can rebuild an object from the export and compare.

## Consequences

- Until sealing is turned on with an off-server store, the gaps in the
  context section stay open. Verify reports every event as unsealed, so
  nobody reading a report can mistake it for sealed evidence.

- Events written since the last run are protected only by signing until the
  next run. With the default interval that is up to five minutes, longer
  while S3 is failing. Verify says how many.
- Someone with the database can delete the unsealed tail without trace.
  Someone with the database and the signing key can rewrite the unsealed
  tail. Neither can touch anything sealed.
- Someone with `s3:PutObject` could add an object under the tenant's prefix.
  It shows as `seal_record_missing`, so the check fails loudly rather than
  quietly. The service role should be the only principal with put rights.
- Objects cannot be deleted before their retention date, even by us, even to
  honour a deletion request. Retention is a product and legal decision, not
  only a setting.
- Verify reads one or a few objects and lists the tenant's versions on every
  call. Listing grows with the number of seals (about 100,000 a year per
  tenant at the default interval, if the tenant is busy). A cheaper check,
  such as reading only the newest key, is the next step when it matters.
- The scheduler's due query is the one query that looks across tenants. It
  reads only tenant ids.
- `evidence_seal_status` is updated in place. It is a working table, not
  evidence.
