## What this changes

<!-- One or two sentences. Link the issue: "Fixes #123". -->

## Why

## How it was tested

<!-- Commands you ran, and any test you added. -->

## Checklist

- [ ] Every commit is signed off (`git commit -s`), under the Developer Certificate of Origin. See `CONTRIBUTING.md`.
- [ ] I ran the checks for each package I changed (`CONTRIBUTING.md` lists them).
- [ ] The change fails closed: an error, timeout or missing value never lets an action through.
- [ ] Docs are updated if behaviour changed.
- [ ] If a user of Riskbound would notice the change, it has a note in `.changes/` (see `.changes/README.md`).
- [ ] If the `/v1/decisions` wire contract changed, the TypeScript SDK and the Python SDK changed with it.
- [ ] Nothing in this change touches `ee/`, or a maintainer agreed to it first.
