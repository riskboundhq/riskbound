# Riskbound gateway

An MCP server that wraps your agent's real MCP tool server and asks Riskbound
before every tool call. The agent's code does not change: its MCP
configuration points at the gateway instead of the tool server.

Each side speaks stdio or MCP Streamable HTTP, in any mix:

| Side                   | stdio                                                   | Streamable HTTP                                |
| ---------------------- | ------------------------------------------------------- | ---------------------------------------------- |
| Agent to gateway       | The agent starts the gateway (the default)              | The gateway listens on a port (`listen`)       |
| Gateway to tool server | The gateway starts the tool server (`upstream.command`) | The gateway connects to a URL (`upstream.url`) |

```
 agent  --MCP-->  gateway  --MCP-->  real tool server
                     |
                     +--> Riskbound: allow, ask a human, or block
```

| Outcome     | What the agent sees                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| allow       | The tool's real result                                                                                      |
| ask a human | The call is held until someone approves or rejects it in the dashboard. Progress is reported while it waits |
| block       | An error result saying why. The tool is never called                                                        |

Lists, resources and prompts pass straight through. The design is in
`../docs/adr/0006-the-gateway-is-an-mcp-proxy.md`.

## The one rule that makes it a control

Move the tool server's credentials out of the agent's environment and into
the gateway's. The gateway passes them to the tool server through
`upstream.env`, or through `upstream.headers` for a tool server at a URL. If
the agent can still reach the tool with its own copy of the
key, the gateway is a suggestion, not a control.

## The gateway's own key

The gateway decides with its own Riskbound key, a **gateway key**. An admin
makes one and names the agents it may act for:

```bash
curl -X POST "$RISKBOUND_URL/v1/gateway-keys" \
  -H "authorization: Bearer $ADMIN_KEY" -H 'content-type: application/json' \
  -d '{"name": "edge gateway", "agents": ["support-bot"]}'
```

The answer holds the key once. Only a gateway key can mark a decision as made
through the gateway, which is what Watch gives credit for, and only for the
agents it is bound to. An agent key that says it is the gateway is blocked
(`via_not_trusted`). To change the agents, make a new key and revoke the old
one (`POST /v1/gateway-keys/:id/revoke`). See
`../docs/adr/0012-gateway-keys.md`.

At start-up the gateway asks Riskbound about its key. It refuses to start if
the key is revoked, is not a gateway key, is not bound to every agent in the
config, or if Riskbound cannot say.

## Configure

```json
{
  "agent": "support-bot",
  "riskbound": { "baseUrl": "http://localhost:8200" },
  "upstream": {
    "command": "node",
    "args": ["payments-server.js"],
    "env": { "PAYMENTS_API_KEY": "${PAYMENTS_API_KEY}" }
  },
  "readOnlyTools": ["list_orders"],
  "tools": {
    "refund_payment": { "tool": "refund", "params": { "amount_minor": "amount_cents" } }
  }
}
```

| Field                 | Meaning                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent`               | The registered agent this gateway acts for over stdio. Not used over HTTP                                                                                                                                                                  |
| `riskbound.baseUrl`   | The Riskbound backend                                                                                                                                                                                                                      |
| `riskbound.apiKeyEnv` | Environment variable holding the gateway key, in both modes. Default `RISKBOUND_API_KEY`. Never put the key in the file                                                                                                                    |
| `riskbound.failMode`  | `closed` (default): if Riskbound cannot be reached, the tool is not called                                                                                                                                                                 |
| `upstream`            | The real tool server. Either `command` (with `args`, `env`, `cwd`) to start it, where `${NAME}` in `env` is read from the gateway's environment, or `url` (with `headers`) to connect to it. See below                                     |
| `readOnlyTools`       | Tools forwarded without a check. Keep it to lookups                                                                                                                                                                                        |
| `allowedTools`        | Optional. The only tools the agent sees and may call. Read-only tools must be listed too. Any other tool is refused by the gateway, without asking Riskbound or calling the tool                                                           |
| `listen`              | Optional. Serve MCP over HTTP instead of stdio. See below                                                                                                                                                                                  |
| `traces`              | Optional. Records each tool call as a step of a run. On by default, with hashes only. See below                                                                                                                                            |
| `tools`               | Optional per tool: the name policy sees, params copied from arguments (dot paths work), and `exposes`, what the tool reaches outside your organisation (`customer`, `public`, `money`, `data`), which a policy reads as `context.exposure` |

With no mapping, a tool is checked under its own name and its arguments are
the params.

Then point the agent at the gateway, for example in an MCP client config:

```json
{
  "command": "riskbound-gateway",
  "args": ["--config", "/path/to/gateway.json"],
  "env": { "RISKBOUND_API_KEY": "rb_gateway_..." }
}
```

## Approved tools

The gateway tells Riskbound which tools the agent is offered, as a hash of
each tool's name, description and inputs. A person approves them on the
dashboard's Agents page. If an approved tool's definition changes later,
Riskbound raises an alert (`../docs/adr/0038-approved-tools.md`).

By default nothing is hidden. Where the organisation has turned on
"approved tools only", the gateway hides every tool that is not approved,
or that changed since, and refuses a call to one before the tool hears of
it. An approval reaches a running session within a minute.

Riskbound keeps the hashes, not the descriptions. A description is read
once for wording that tries to steer a model, and dropped. To report
nothing:

```json
{ "approvedTools": { "report": false } }
```

## What tools send back

Every tool's result is checked before the agent reads it, for checked
tools and for read-only ones. Riskbound reads the text for secrets,
personal data and wording that tries to take over a model, and your rules
for `Action::"receive"` decide (`../docs/adr/0037-screening-what-tools-return.md`).
With no such rule every result is delivered, and what was found still goes
to the evidence log and can raise an alert.

A withheld result is replaced by a message that names the rule and says
the tool was called. A result that could not be checked is withheld,
unless the gateway is set to fail open and Riskbound is unreachable. The
text is read and dropped. To turn it off:

```json
{ "results": { "check": false } }
```

It adds one request to Riskbound for each tool call. Withholding a result
does not undo what the tool did. Pictures and files in a result are not
read.

## Traces

The gateway records each tool call as a step of a run: the tool's name, the
timing, whether it failed, and a hash of what went in and what came out.
A checked call is tied to the decision Riskbound made for it. Read-only
calls are recorded too. The agent's code does not change.

These steps are ones Riskbound saw happen, unlike steps an agent reports
through the SDK. They appear on the Runs page of the dashboard, marked as
recorded by the gateway.

```json
{ "traces": { "enabled": true, "content": "none" } }
```

| `content`        | What happens to the arguments and the result of each call                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `none` (default) | Hashed in the gateway. The text never leaves it                                                                             |
| `screen`         | Also sent to Riskbound, which reads it for secrets, personal data and injected wording, records what it found, and drops it |
| `store`          | Also kept for a reviewer, if your organisation has turned storing on. A text with a secret in it is never kept              |

Recording is best effort. If the steps cannot be sent, the gateway logs it
and tool calls go on exactly as before: every call is still checked, and
still refused when Riskbound cannot be reached. Against a Riskbound from
before traces, the gateway turns them off for the session and says so
once. See `../docs/adr/0029-traces.md`.

## Front a remote tool server over HTTP

Give `upstream` a `url` in place of a `command`, and the gateway connects to
the tool server over MCP Streamable HTTP. Everything else is the same: every
tool call is checked first, and only a call that was allowed is sent on.

```json
{
  "agent": "support-bot",
  "riskbound": { "baseUrl": "http://localhost:8200" },
  "upstream": {
    "url": "https://tools.example.com/mcp",
    "headers": { "Authorization": "Bearer ${PAYMENTS_MCP_TOKEN}" }
  },
  "readOnlyTools": ["list_orders"]
}
```

| Field              | Meaning                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `upstream.url`     | The tool server's MCP endpoint. It must be `https`. Plain `http` is accepted only for `localhost`, `127.0.0.1` and `[::1]`. A user name or password in the URL is refused  |
| `upstream.headers` | Optional. Sent on every request to the tool server. Every value must take its secret from the gateway's environment as `${NAME}`. A value written into the file is refused |

The rules:

- **Credentials come from the environment.** `PAYMENTS_MCP_TOKEN` above is
  read when the gateway starts. If it is missing or empty, the gateway does
  not start. The value is never logged and never sent to the agent.
- **The agent must not hold that credential.** If the agent can reach
  `tools.example.com` with its own copy of the token, it can go around the
  gateway. Where you can, also limit the tool server to the gateway's
  network address.
- **No start without the tool server.** The gateway opens its MCP session
  when it starts. If the URL does not answer, or refuses the credential, the
  gateway exits.
- **A tool server that goes away fails the call.** The agent gets an error
  and nothing is sent on. The gateway does not retry a tool call, so a call
  is never run twice. If the connection breaks after the call was sent, the
  agent gets an error and the tool may or may not have run, as with any
  network call. The decision is reported as failed.
- **A lost session stops the gateway.** If the tool server restarts and no
  longer knows the gateway's session, the gateway logs it and stops, as it
  does when a tool server it started exits. Run it under something that
  starts it again (Docker's `restart`, systemd).
- **Redirects stay on the same origin.** A redirect to another host is not
  followed, so the headers never reach a host the config did not name.
- **The log shows the URL without its query string.** Put secrets in
  headers, not in the URL.

`command` and `url` cannot be mixed, and neither can `env` with `url` or
`headers` with `command`. OAuth sign-in to the tool server is not built: use
a token in a header.

## Serve remote agents over HTTP

Add a `listen` block and the gateway serves MCP Streamable HTTP instead of
stdio. One gateway can serve several agents.

```json
{
  "riskbound": { "baseUrl": "http://localhost:8200" },
  "upstream": { "command": "node", "args": ["payments-server.js"] },
  "readOnlyTools": ["list_orders"],
  "listen": {
    "host": "127.0.0.1",
    "port": 8310,
    "path": "/mcp",
    "agents": [
      { "agent": "support-bot", "keySha256": "<sha256 of its agent key>" },
      { "agent": "billing-bot", "keySha256": "<...>", "allowedTools": ["list_orders"] }
    ]
  }
}
```

Each agent sends its own Riskbound agent key as a Bearer token on every
request (`Authorization: Bearer rb_agent_...`). That key says who is
calling. Decisions are made with the gateway's own key. The gateway:

- refuses a request with no key, or with a key whose SHA-256 is not in
  `listen.agents`, with 401. No MCP session opens;
- ties each MCP session to the key that opened it, and refuses that session
  with any other key (403);
- asks Riskbound with the gateway key and the `agent` name from its entry.
  The agent cannot pick its own name;
- refuses an agent key from another tenant than the gateway key (401), and
  an agent the gateway key is not bound to (503);
- uses the entry's `allowedTools` if it has one, else the top-level one.

`upstream` can be a `command` or a `url` here too. With a `url`, the agent's
key stops at the gateway and the tool server sees only `upstream.headers`.

The gateway never stores keys, only their hashes. Print the hash of a key:

```bash
printf %s "$AGENT_KEY" | riskbound-gateway hash-key
```

### Admit outside agents on a passport

Another organisation's agent can use your tools without a key of yours, on
a passport: a short signed statement from Riskbound about who runs the
agent and what stands behind it (ADR 0041). Both organisations must be on
the same Riskbound server.

```json
{
  "listen": {
    "port": 8300,
    "passports": {
      "audience": "https://tools.example.com/mcp",
      "agent": "visitors"
    }
  }
}
```

- `audience` is this gateway's public address. A passport made for another
  place is refused.
- `agent` is one of your own registered agents. Admitted agents act as it,
  so your policy, limits and record apply. The gateway's own key must be
  bound to it.
- `agents` can be left out, for a gateway that serves only outside agents.

The outside agent sends its passport as the Bearer token. The gateway
shows it to Riskbound, which answers whether your organisation admits it:
turn admission on and list the organisation on the dashboard's Passports
page first. The gateway only carries the answer.

Every decision in such a session carries the passport. Riskbound checks it
again and hands it to your policy as `context.passport`, so the policy,
not the passport, decides each action. The session closes when the
passport runs out, when its holder is stopped, or when you take the
organisation off your list. A newer passport of the same agent keeps the
session. A session opened on a passport never fails open, whatever
`failMode` says.

### Revoked keys and idle sessions

A hash in the config is not enough on its own: a revoked key still has the
same hash. So the gateway also asks Riskbound (`GET /v1/auth/key`) whether the
key is live:

- before it opens a session. A revoked key gets 401. If Riskbound cannot be
  reached, or does not give a clear yes, the session is refused with 503.
  This is fail-closed whatever `failMode` says;
- again for every open session every `listen.keyCheckIntervalMs`. A key that
  is revoked, or that Riskbound cannot vouch for, loses its sessions. Its
  running calls are aborted and read-only tools stop working too.

The gateway's own key is checked at the same times. While it fails, no
session opens (503), and at the next interval every open session closes.

A session with no request for `listen.idleTimeoutMs` is closed. A call that
is still running, such as one waiting for approval, keeps it open. The agent
opens a new session when it comes back, and its key is checked again.

| Field                       | Default               | Meaning                                                                                                                         |
| --------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `listen.keyCheckIntervalMs` | `60000`               | How often each open session's key is checked again. A revoked key keeps working for at most this long, plus one request timeout |
| `listen.idleTimeoutMs`      | `900000` (15 minutes) | Close a session with no request for this long                                                                                   |

### Health

`GET /health` needs no key. It answers 200 `{"status":"ok","upstream":"connected"}`
while the gateway serves and its upstream tool server is connected, and 503
otherwise. It says nothing else. Use it for container and reverse proxy
health checks. `listen.path` cannot be `/health`.

`host` defaults to `127.0.0.1`. Keys travel in a header, so put TLS in front
of the gateway before it listens anywhere but loopback. In HTTP mode
`RISKBOUND_API_KEY` holds the gateway key, as over stdio. The agents' keys are
never in the gateway's environment.

## Try it

With the backend running and seeded (`npm run db:seed:dev` prints an agent
key and a gateway key bound to `support-bot`):

```bash
npm install
npm run build
PAYMENTS_API_KEY=demo RISKBOUND_API_KEY=<gateway key> npx tsx examples/agent.ts
```

It lists tools, runs a lookup, sends a $40 refund (allowed) and a $900 refund
(blocked), then times calls with and without the gateway. Add
`ASK_FOR_APPROVAL=1` to send a $480 refund that waits for you to approve it in
the dashboard. Set `RISKBOUND_GATEWAY_DEBUG=1` to log each decision's timing.

The HTTP version starts the gateway on port 8310 (set `PORT` to change it),
shows a request with no key being refused, then connects with the agent key:

```bash
PAYMENTS_API_KEY=demo RISKBOUND_AGENT_KEY=<agent key> RISKBOUND_GATEWAY_KEY=<gateway key> npx tsx examples/agent-http.ts
```

## What it costs

The gateway answers the agent as soon as the tool returns. It reports the
result to Riskbound after that, in the background (the SDK's
`reportResult: "background"`). A failed report is logged and never changes
the agent's result.

Measured on a laptop against the production images (2026-12-09, 2,000 calls
after warm-up, HTTP mode, a tool that answers at once):

| Callers at once | Without the check, median | With the check, median | Added, median | Added, 95th |
| --------------- | ------------------------- | ---------------------- | ------------- | ----------- |
| 1               | 1.3 ms                    | 8.8 ms                 | 7.4 ms        | 10.1 ms     |
| 4               | 1.4 ms                    | 14.8 ms                | 13.4 ms       | 17.1 ms     |
| 16              | 3.6 ms                    | 65.0 ms                | 61.5 ms       | 87.1 ms     |

The added time is the decision round trip, and it grows when many agents of
one organisation act at once. `../docs/benchmark.md` has the method and what
these numbers do not show. They are not production numbers: measure on your
own setup with `cd e2e && npm run bench`.

## Not built yet

Dry runs (MCP has no standard way to ask a tool for one), policy checks
inside the gateway without a round trip, OAuth sign-in to a tool server at a
URL, more than one tool server behind one gateway, and the older HTTP+SSE
MCP transport.

## Develop

```bash
(cd ../sdk && npm install && npm run build)   # the gateway uses the local SDK
npm install
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```
