# Riskbound Python SDK: project notes

- **It mirrors the TypeScript SDK** (`../sdk`). Same outcomes, same fail-closed
  rules, same wire contract. A change to one needs the matching change to the
  other, in the same commit, and to the backend's `/v1/decisions` routes if
  the contract moves. The traces contract is `/v1/runs/steps` (`../docs/adr/0029`).
- **The SDK never decides.** See `../docs/adr/0005`.
- **No runtime dependencies.** Standard library only.
- **Python 3.10 and up.** 3.9 is end of life and no longer on CI runners. Keep `Optional` and `Union` in type aliases; they
  are evaluated at runtime.
- **Typed.** `mypy --strict` passes on `src` and `tests`.
- Tests use a real local HTTP server (`tests/fake_server.py`), not mocks of
  the transport.
- Run `ruff check . && ruff format --check . && mypy && pytest` before calling
  work done. CI runs it on the oldest and newest supported Python.
- Plain, short sentences in comments and docs. No em-dash characters.
