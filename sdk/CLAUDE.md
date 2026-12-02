# Riskbound SDK: project notes

- **The SDK never decides.** It sends the request and carries out the answer.
  Do not add policy logic here. See `../docs/adr/0005`.
- **No runtime dependencies.** Keep it that way so it is easy to audit and to
  port to Python.
- **Fail closed by default.** Fail-open is a per-guard choice and applies only
  to "unavailable" (network error, timeout, 5xx). It never applies to a 4xx,
  and never after a person has been asked.
- **A reporting failure must not change the caller's result.** The action has
  already run. Surface it through `onError`.
- The wire contract is the backend's `/v1/decisions` routes, in
  `../src/modules/decisions`. A change there needs the matching change in
  `src/types.ts`, in the same commit, and in the Python SDK
  (`../sdk-python`).
- Run `npm run lint && npm run typecheck && npm test && npm run build` before
  calling work done.
- Plain, short sentences in comments and docs. No em-dash characters.
