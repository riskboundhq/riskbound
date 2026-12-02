# Changing access or permissions

Granting a role is a quiet way to widen what an agent, or an attacker
steering it, can reach. Short read-only grants are routine. Admin grants and
grants to the agent itself are not.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `grant_access` | To give a user, group or service a role |
| `revoke_access` | To take a role away |

## Params

`grant_access`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `grantee` | string | yes | Who gets the role. Use the same id as the agent's key when it is an agent |
| `role` | string | yes | The role name |
| `duration_hours` | whole number | yes | How long until it expires |

`revoke_access`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `role` | string | yes | The role being removed |

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| `viewer` for up to 24 hours | `allow` | `grant-viewer-short` |
| `viewer` or `editor`, longer | `ask_human` | `grant-needs-approval` |
| Any other role | `block` | `grant-roles-not-allowed` |
| `grantee` is the agent itself | `block` | `grant-not-to-self` |
| More than 720 hours (30 days) | `block` | `grant-max-duration` |
| Revoke any role but `admin` or `owner` | `allow` | `revoke-ordinary` |
| Revoke `admin` or `owner` | `ask_human` | `revoke-privileged-needs-approval` |

`grant-not-to-self` compares `grantee` with `context.agent`, the agent key
Riskbound sets. A request cannot change `context.agent`.

## Tune it

- Edit the two role lists in `grant-needs-approval` and
  `grant-roles-not-allowed`. Keep them the same.
- Change `24` and `720` to move the time limits.
