# End-to-end tests

The whole product, as a customer would run it: the production images from
`deploy/docker-compose.deploy.yml`, driven through the public API, the
TypeScript SDK, the MCP gateway and the dashboard in a real browser. Its own
package, with Playwright as the runner.

## Run it

Needs Docker and Node 22.18 or later. Ports 18000, 18310 and 13210 must be
free.

```bash
cd e2e
npm install
npx playwright install chromium
npm run e2e
```

`npm run e2e` does everything and cleans up after itself:

1. Builds the SDK and the dashboard, and the API and gateway images, the
   same way CI and the deploy workflow do.
2. Writes `e2e/.run/`, which plays the part of `/opt/riskbound-<env>` on the
   server: a copy of the deploy compose file, a `.env` with fresh passwords
   and a fresh evidence signing key, `gateway.json` and `gateway.env`.
3. Starts Postgres and Redis, migrates with the `migrate` service, then
   starts the API with `docker compose`, as the deploy does.
4. Runs the tests. Playwright starts the built dashboard against the API.
5. Stops the stack and deletes its volumes, pass or fail.

Options:

|                                     |                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `E2E_SKIP_BUILD=1 npm run e2e`      | Reuse the images and dashboard build from the last run                                                                                                                               |
| `E2E_KEEP=1 npm run e2e`            | Leave the stack running afterwards. `npm run stack:down` stops it                                                                                                                    |
| `E2E_EE=0 npm run e2e`              | Run the API as the Community edition (`RISKBOUND_EE=0`). The Insure and SSO tests skip, and a test checks that their routes answer 402. The default is Enterprise on (docs/adr/0018) |
| `npm run e2e -- --grep gateway`     | Arguments after `--` go to `playwright test`                                                                                                                                         |
| `npm run stack:up`, then `npm test` | Start the stack once, run the tests as often as you like                                                                                                                             |

`npm run bench` uses the same stack to time a check through the SDK and
the gateway. See `../docs/benchmark.md`.

A failed run prints the API's last logs, and the gateway's if a gateway
test failed. Traces and screenshots of failed browser steps are in
`test-results/`.

## What it covers

| Test                  | Flow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant.setup.ts` 1   | `create-tenant` in the API image makes a tenant and prints its admin key. A second run with the same name and a run with no name are refused                                                                                                                                                                                                                                                                                                                                           |
| `tenant.setup.ts` 2   | The refund policy from `docs/use-case-refunds.md` is stored, simulated, made live. The agent is registered                                                                                                                                                                                                                                                                                                                                                                             |
| `tenant.setup.ts` 2b  | The agent gets its own key from `POST /v1/keys`. It is listed by prefix, never in full. It cannot reach admin routes or make keys. A spare key is revoked and refused at once                                                                                                                                                                                                                                                                                                          |
| `core.spec.ts` 3      | A $40 refund through the SDK is allowed, runs, and is recorded as executed                                                                                                                                                                                                                                                                                                                                                                                                             |
| `core.spec.ts` 4      | A $480 refund waits. A person signs in to the dashboard, sees it on Approvals and approves it. The SDK call then runs the action once, and the evidence names the person                                                                                                                                                                                                                                                                                                               |
| `core.spec.ts` 4b     | The dashboard's Keys page lists the agent key, makes a key and shows it once, and revokes it after a confirm. The revoked key gets 401                                                                                                                                                                                                                                                                                                                                                 |
| `core.spec.ts` 5      | A $900 refund is blocked and the action never runs                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `core.spec.ts` 5b     | Four blocked refunds raise one alert, with no order or amount in it. A person sees it on the Alerts page and resolves it, then changes a rule there                                                                                                                                                                                                                                                                                                                                    |
| `core.spec.ts` 5c     | A stricter policy is replayed against the day's real decisions through the API and on its page in the dashboard. It shows the refund that would now wait for a person, and nothing goes live                                                                                                                                                                                                                                                                                           |
| `core.spec.ts` 5i     | An admin adds a person on the People page and gets their link. In a browser of their own, with a virtual device that holds passkeys, the person opens the link, adds a passkey and is signed in under their name. The link does not work a second time. They sign out and back in with the passkey alone, then turn on "people only": the admin key is sent back to the sign-in page and refused there, while the API still takes it. They turn it off again                           |
| `core.spec.ts` 5j     | A feed key reads the security feed from the start, a page at a time, in order with no repeat. The blocked refund, the approval and the alert of the earlier flows are in it, and no order or param of any action. The key is refused on every other route, and stops working when revoked                                                                                                                                                                                              |
| `core.spec.ts` 5k     | A person records a loss on the Losses page against a refund that ran. It is on the record with the agent and currency taken from the decision, in the feed without its note, and the indicative price reads it. The benchmark is refused until the organisation is counted, and gives nothing pooled while fewer than five are. The loss is closed                                                                                                                                     |
| `core.spec.ts` 5l     | Enterprise. A person writes down a cover on the Cover page and brings it into force. A refund runs under it, a loss is recorded, and a claim is opened: the record supports it for the loss less the excess, capped at the per-action limit. It is sent, accepted and paid in the dashboard. The signed claim file holds every event about the action and not the note, and the statement puts the fee on the value guaranteed                                                         |
| `core.spec.ts` 5m     | An admin sets requirements for outside agents on the Passports page and publishes them. Anyone reads them at the link with no key, the organisation checks its own agent against them, and the link stops working when they are taken down. A published attack test is added to the public list and taken off again                                                                                                                                                                    |
| `core.spec.ts` 6      | The kill switch blocks every action, even allowed ones. Releasing it lets work go on                                                                                                                                                                                                                                                                                                                                                                                                   |
| `core.spec.ts` 7      | `GET /v1/events/verify` is clean, and the export passes `scripts/verify-evidence.ts --require-signed` with the public key the run made. One changed amount makes it fail                                                                                                                                                                                                                                                                                                               |
| `gateway.spec.ts`     | The gateway container in HTTP mode, in front of a stand-in tool server (`tool-server/payments.mjs`). No key or a wrong key gets 401. $40 reaches the tool, $900 does not, $480 is held until approved, the kill switch stops it. The tool server itself reports what reached it                                                                                                                                                                                                        |
| `gateway.spec.ts` 8f5 | A second organisation on the same server asks for a passport for its agent, made for this gateway. The gateway refuses it until the host admits that organisation by its id. Then the agent connects with the passport alone and an allowed refund reaches the tool, recorded for the host's own agent for visitors. The Passports page shows the admitted organisation and the passport. When the partner pauses its own agent, its next action is blocked before the tool is reached |
| `optional.spec.ts`    | Features a server may not have, below                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### Features switched on when present

Each is found by asking for its route. A server without the route gets a
skipped test with the reason in the report, not a failure.

| Feature         | Route probed              | What runs                                                                                                                                                                                                       |
| --------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standards packs | `GET /v1/standards`       | List, one report, a signed export checked with `scripts/verify-standards-pack.ts`                                                                                                                               |
| Insurer pack    | `GET /v1/insure/exposure` | Exposure names the test agent, price, a signed pack                                                                                                                                                             |
| SSO             | `GET /v1/sso`             | Settings read; a sign-in for an unknown login name is refused                                                                                                                                                   |
| Gateway keys    | `GET /v1/gateway-keys`    | The gateway runs with its own gateway key bound to the agent. An admin key claiming `via: gateway` is blocked. A gateway key cannot act for other agents or approve. Revoking it stops the gateway's tool calls |

## Against staging, later

Set the API URL and an admin key, and no stack is started:

```bash
E2E_API_URL=https://api-staging.<domain> \
E2E_ADMIN_KEY=rb_admin_... \
E2E_EVIDENCE_PUBLIC_KEY="$(cat staging-evidence.pem)" \
npm run e2e
```

- Use a tenant made for this. The suite makes a new policy version live,
  registers an agent per run and turns the kill switch on and off.
- `E2E_EVIDENCE_PUBLIC_KEY` is the public key `evidence-keygen` printed for
  that environment, as PEM text or a file path. It must come from you, not
  the server. Without it, the export check is skipped.
- `E2E_DASHBOARD_URL` points the browser test at a deployed dashboard.
  Without it, the local dashboard build is started against the staging API.
- Skipped against a remote server: the `create-tenant` checks (it needs
  compose on the same machine; make the tenant on the server as
  `docs/deployment.md` says) and the gateway tests (they start their own
  gateway container).

## Notes

- The agent, through the SDK and the gateway, uses its own agent key, made
  by the setup project with `POST /v1/keys` (ADR 0017).
- The tests share one tenant and run in order, one worker. The `setup`
  project makes the tenant and policy; `core`, `gateway` and `optional`
  each need only that.
- CI runs this in `.github/workflows/e2e.yml`: nightly and by hand, not on
  every push.

## The README's screenshots

`tests/readme-shots.spec.ts` takes the three dashboard screenshots the main
README shows, from a tenant of its own with demo data. It skips itself
unless `E2E_README_SHOTS` names a folder:

```bash
npm run stack:up
E2E_README_SHOTS=/some/folder npx playwright test --project=readme
npm run stack:down
```

Then turn each PNG into the `.webp` of the same name under `docs/assets/`,
for example with `cwebp -q 86`.
