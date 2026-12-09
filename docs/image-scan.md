# What the image scan reports

Every pull request, and every week, the three images are built and scanned
with Grype (`.github/workflows/security.yml`). The findings are in the
repository's Security tab. This page says what is still reported and why,
so a reader does not have to work it out. Checked on 2026-12-09.

A scanner lists a package that has a known flaw. It does not know whether
the flaw can be reached in this image. For each group below we say whether
it can.

## Before and after

| Image | Critical | High | Medium |
|---|---|---|---|
| API, before | 1 | 52 | 24 |
| API, now | 0 | 10 | 3 |
| Dashboard, before | 1 | 43 | 16 |
| Dashboard, now | 0 | 9 | 0 |
| Gateway, before | 1 | 44 | 16 |
| Gateway, now | 0 | 32 | 6 |

Most of what went was in npm's own dependencies. npm ships with the Node
base image and the API and dashboard never ran it, so those images no longer
carry it. The one critical finding was there too, in `cross-spawn`. It only
affects Windows, and these are Linux images.

## What is left

### busybox: 9 high in each image

Three flaws in busybox 1.38.0, each counted for three Alpine packages
(`busybox`, `busybox-binsh`, `ssl_client`). They crash the shell or `awk`
when either is given crafted input.

- **Fix:** none published by Alpine on the day we checked.
- **Reachable:** not from a request. No Riskbound service passes input to a
  shell or to `awk`. The shell runs only what the image or its operator
  wrote: the start command and, in the gateway, the operator's own
  `upstream.command`.
- **What we do:** rebuild on the next base image that has the fix. Every
  release pulls the current base image.

### tar, glob, minimatch: 22 high and 6 medium, gateway only

These are npm's own dependencies. The gateway image keeps npm because a
tool server can be started with `npx -y <package>` (`docs/deployment.md`).
We install the newest npm 11 in the image, which cleared the critical
finding and 12 high ones. The rest have fixes only in `tar` 8, which no
released npm uses yet.

- **Reachable:** only while `npx` downloads and unpacks a package, and only
  if the operator set `upstream.command` to use `npx`. The flaws need a
  crafted archive. The archive is the package the operator chose to run,
  which already runs with the gateway's rights once unpacked.
- **If you do not use `npx`:** none of it runs. A gateway with
  `upstream.url`, or with a command that starts a tool server already in
  the image, never starts npm.
- **Not done:** we have not read each of the 22 advisories on its own. They
  share the one package and the one way in.

### zod: 1 high in the API and the gateway

GHSA-mrhx-c7xc-m3w5. zod validates every item of a list and keeps a record
of each one that fails, with no limit. The fix is in zod 4.6.6 only. The
API and the MCP SDK the gateway is built on both use zod 3.

- **Reachable in the API: it was, and is now closed.** zod's own `.max()`
  on a list does not stop it. We measured it: a 1 MB body, the largest the
  API reads, carrying 500,000 junk items cost one request about 170 ms and
  about 170 MB, on three fields that any caller with a valid key could
  send. Those fields now check the length before any item is read
  (`src/common/bounded-array.ts`), and the same request is refused at once.
  The finding stays in the scan, because the scan sees the package and not
  how it is used.
- **Reachable in the gateway: not measured.** The gateway reads MCP messages
  with the MCP SDK's own schemas, which we do not control. A caller needs
  the agent's key to reach it.
- **What we do next:** move to zod 4 when the MCP SDK does.

### @nestjs/core and file-type: 3 medium, API only

- `@nestjs/core` (GHSA-36xv-jgw5-4q75): fixed in Nest 11. The API is on
  Nest 10. We have not yet judged whether the affected feature is in use.
- `file-type` (two findings): comes with Nest for checking uploaded files.
  The API takes no file uploads and never calls it.
- **What we do next:** the move to Nest 11 clears all three.

## Fixed by updating a library

| Package | From | To | Note |
|---|---|---|---|
| `body-parser` | 1.20.4 | 1.20.9 | A request with extra bytes after a compressed body could stop a server. We tried four ways on our own stack and the API stayed up each time. Updated all the same |
| `multer` | 2.0.2 | 2.5.0 | Comes with Nest for file uploads. The API takes none |
| `qs` | 6.14.3 | 6.16.1 | Four medium findings |

These are pinned in `overrides` in `package.json`, because Nest 10 asks for
the older versions by exact number. Remove the pins with the move to
Nest 11.

## The scan does not fail a pull request

It reports and does not block. A finding with no fix would block every pull
request until someone else published one. To make it block, set
`fail-build: true` in the workflow and list the accepted findings in a
`.grype.yaml`.
