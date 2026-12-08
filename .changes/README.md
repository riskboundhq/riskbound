# Change notes

One small file for each change a user of Riskbound would notice. They are
the release notes, written while the change is fresh. At release time they
become a section of `CHANGELOG.md` and the text of the GitHub release.

## When to add one

Add a note when someone who runs Riskbound, or calls it from an SDK, would
see the change: a new feature, a fix for a bug they could have hit, a
change in behaviour, a new setting, a security fix.

Skip it for refactors, tests, CI, typo fixes and anything else nobody
outside the repository would notice. The commits hold that history.

## The file

Give it a short name in lower case with dashes, such as
`.changes/gateway-records-tool-calls.md`:

```markdown
---
type: added
area: gateway
---

The gateway records every tool call as a step of a trace, with no change to
agent code.
```

| Key | Values |
|---|---|
| `type` | `added`, `changed`, `fixed`, `security` |
| `area` | `api`, `sdk`, `sdk-python`, `gateway`, `dashboard`, `cli`, `deploy`, `docs`, `enterprise` |

Write one or two plain sentences, for the person who runs Riskbound and not
for the person who reviews the code. Say what a change does not do when
that matters. No names of people or customers. Under 400 characters.

A change that breaks something a user relies on is `changed`, and its note
starts with what they have to do.

## Commands

```bash
node scripts/changes.mjs check     # every note is well formed. CI runs this
node scripts/changes.mjs preview   # what the next release section would say
```

## At release time

A maintainer runs this just before the tag, and commits the result:

```bash
node scripts/changes.mjs release 0.9.0
```

It writes the `0.9.0` section of `CHANGELOG.md` from the notes and deletes
them. The release workflow then puts that section on the GitHub release.
