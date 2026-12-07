# ADR 0028: Gateway HTTP transports

Date: 2026-12-07. Status: accepted.

## Context

The gateway stands between an agent and its MCP tool server (ADR 0006). It
has two sides, and each side needs a transport.

The agent side already speaks stdio and MCP Streamable HTTP (ADR 0006
addenda, ADR 0012). The tool side spoke only stdio: the gateway started the
tool server as a child process. Most production tool servers are not
programs a team starts. They are services at a URL. A team could not put
the gateway in front of one.

## Decision

### The upstream can be a URL

`upstream` in `gateway.json` is one of two shapes:

```json
{ "command": "node", "args": ["server.js"], "env": { "KEY": "${KEY}" } }
```

```json
{ "url": "https://tools.example.com/mcp",
  "headers": { "Authorization": "Bearer ${PAYMENTS_MCP_TOKEN}" } }
```

With `url`, the gateway connects with the MCP SDK's Streamable HTTP client
transport. The proxy code does not change. It holds an MCP client and does
not know which transport is under it, so the check, the mapping and the
fail-closed paths are the same code in both cases.

A config must give exactly one of `command` and `url`. `env`, `args` and
`cwd` go only with `command`, and `headers` only with `url`. A mix is
refused, so a typo cannot quietly pick the wrong kind. Old config files
have only `command` and stay valid.

### The URL must be https, except on loopback

Plain `http` is accepted only when the host is `localhost`, `127.0.0.1` or
`[::1]`. Tool arguments and the upstream's credential cross this
connection, so it must not be readable on a network. A URL with a user
name or password in it is refused: credentials go in headers.

### Headers come from the environment

Every value in `upstream.headers` must hold at least one `${NAME}`, which
is read from the gateway's environment at start-up. A value with no
`${NAME}` is refused when the config is parsed. This keeps the rule the
gateway already had for `upstream.env`: no secret in the config file. It is
stricter than `upstream.env`, which allows plain values, because a header
on an outbound request is nearly always a credential.

A missing or empty variable stops the gateway from starting. So does a
value that could not be a header, such as one with a line break. The error
names the header and the variable, never the value. Headers the transport
sets itself (`Mcp-Session-Id`, `Content-Type` and the like) cannot be
configured.

The headers are sent to the configured origin only. The transport's
redirect policy is `same-origin`: a redirect to another host is not
followed and the request fails.

### What happens when the upstream fails

- **At start-up.** The gateway opens the MCP session before it serves any
  agent. If the URL does not answer, refuses the credential or redirects
  away, the gateway exits. An agent is never served by a gateway with no
  upstream.
- **During a call.** The call is checked first, as always. If forwarding
  it fails, the agent gets an error, and the decision is reported as
  failed. The gateway does not retry a tool call, so no call runs twice.
- **A lost session.** A Streamable HTTP server answers 404 to a session id
  it no longer knows, for example after a restart. The MCP client does not
  open a new session by itself. Left alone, every call would fail while
  `/health` still said the upstream was connected. So on that 404 the
  gateway closes its upstream client. The gateway process then stops, the
  same as when a stdio upstream exits, and its supervisor starts it again
  with a fresh session.

None of these paths forwards a call that was not checked. The check
happens before the gateway touches the upstream, on every path.

### The agent side stays as it is

The HTTP listener was built before this ADR, and this ADR does not change
it. For the record, since the two sides are now documented together:

- It binds to `127.0.0.1` unless `listen.host` says otherwise.
- It cannot run without authentication. `listen.agents` must hold at least
  one entry, so there is no open mode to refuse on a wider address.
- Each caller sends its own Riskbound agent key as a Bearer token. The
  gateway holds only the SHA-256 of each key and compares hashes in
  constant time. It also asks Riskbound whether the key is live, before a
  session opens and on an interval.
- The acting agent is the `agent` name of the config entry the key
  matches. The caller cannot choose it. Decisions are made with the
  gateway's own key, which Riskbound binds to those agent names (ADR 0012).
  A session stays with the key that opened it.

We looked at adding a single shared bearer token, read from an environment
variable, as a second way to authenticate callers. We did not add it. A
shared token cannot say which agent is calling, so it would only work with
one agent per gateway process, and it could not be revoked through
Riskbound the way an agent key can. The per-agent keys already cover the
one-agent case with one entry in `listen.agents`. Two ways to authenticate
would be two things to get wrong.

## Why

- **One code path for the check.** Swapping the transport under the MCP
  client leaves the decision logic untouched. The new code is the config
  shape and the connection, nothing that decides.
- **Fail closed is the default of the design, not an extra.** The gateway
  asks Riskbound, then forwards. A dead upstream can only make the second
  step fail.
- **The credential rule is the same everywhere.** Riskbound keys, tool
  environment variables and now upstream headers all come from the
  gateway's environment.

## What it does not do

- **OAuth to the upstream.** The MCP authorization flow (discovery, tokens
  that refresh) is not wired in. Use a static token in a header. A tool
  server that only offers OAuth sign-in cannot be fronted yet.
- **Reconnect in place.** A lost upstream session stops the gateway. It
  does not open a new session and carry on. That needs the proxy to swap
  its client under running sessions, and it is not worth it while a
  restart takes a second.
- **Plain http to a private network.** A tool server on another container
  or host must offer https. There is no switch to allow plain http beyond
  loopback. If this blocks a real deployment, add an explicit, loudly named
  option then, not a quiet default.
- **Stop the agent from going around.** The gateway is a control only if
  the agent cannot reach the URL with its own credential. With a child
  process the credential lived only in the gateway's environment. With a
  URL, the operator must also take the token away from the agent, and
  should limit the tool server to the gateway's address where it can.
- **Tell whether a broken call ran.** If the connection drops after the
  request left, the gateway cannot know if the tool acted. It reports the
  decision as failed and returns an error. This is true of any network
  call, and it is why the gateway never retries.
- **Check the upstream's certificate beyond the default.** Node's normal
  TLS checks apply. Certificate pinning and client certificates are not
  built.
- **Several upstreams.** One gateway still fronts one tool server.
- **The older HTTP+SSE transport.** Only Streamable HTTP is supported.
