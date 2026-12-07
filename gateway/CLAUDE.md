# Riskbound gateway: project notes

Read `../docs/adr/0006-the-gateway-is-an-mcp-proxy.md` first.

- **stdout is the MCP protocol.** Never print to it. Log with `console.error`
  only; the linter enforces this.
- **The gateway never decides.** It carries out decisions with the SDK's
  `guard()`. Do not add policy logic here.
- **Forward exactly what was checked.** The arguments sent to the real tool
  must be the same object the decision was made on.
- **Fail closed.** Every error path returns an error result without calling
  the tool, unless the config says `failMode: "open"`, and even then a
  rejected request (4xx) never runs the tool.
- **A tool's own error is not a Riskbound error.** It is passed back to the
  agent as it was, and the decision is reported as failed.
- **Credentials come from the environment**, through `${NAME}` in
  `upstream.env` or `upstream.headers`. Never read secrets from the config
  file. A header value with no `${NAME}` is refused.
- **The upstream is a command or a URL** (`src/upstream.ts`, ADR 0028). A
  URL must be https unless it is loopback. Never log a header value or the
  URL's query string, and never retry a tool call.
- Tests run the real MCP SDK over in-memory transports (and real local
  HTTP servers in `test/http.spec.ts` and `test/upstream-http.spec.ts`), with
  a fake tool server and a stand-in Riskbound API (`test/harness.ts`).
- The SDK is a local dependency (`file:../sdk`). Build it before type-checking
  or testing here.
- Run `npm run lint && npm run format:check && npm run typecheck && npm test &&
  npm run build` before calling work done.
- Plain, short sentences in comments and docs. No em-dash characters.
