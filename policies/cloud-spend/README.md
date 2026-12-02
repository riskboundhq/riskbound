# Spending on cloud resources

Agents that create infrastructure can run up a bill fast. This template
looks at the monthly cost of what is about to be created.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `provision_resource` | To create a VM, database, cluster, GPU or any billed resource |

## Params

| Param | Type | Required | Meaning |
|---|---|---|---|
| `monthly_cost_minor` | whole number | yes | Estimated monthly cost in minor units. `4000` is $40.00 a month |
| `resource_type` | string | yes | Such as `vm`, `database`, `cluster`, `gpu` |
| `region` | string | yes | Such as `us-east-1` |

The param is `monthly_cost_minor`, not `amount_minor`, on purpose. It is a
rate, not money spent now, so it does not count toward the agent's daily
spend cap.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Up to $100 a month | `allow` | `cloud-small` |
| Up to $5,000 a month | `ask_human` | `cloud-needs-approval` |
| A GPU up to $5,000 a month | `ask_human` | `cloud-needs-approval` |
| More than $5,000 a month, caller has a plan step | `dry_run` | `cloud-plan-only` |
| More than $5,000 a month, no plan step | `block` | `no_matching_policy` |
| More than $50,000 a month | `block` | `cloud-hard-cap` |
| A region not on the list | `block` | `cloud-regions` |

`cloud-gpu-needs-a-person` is a `forbid` on `Action::"act"` only. It stops a
GPU from running on its own but leaves the way to a person open.

## Tune it

- Change `10000`, `500000` and `5000000` to move the lines.
- Edit the region list in `cloud-regions`.
- Pass a plan step such as `terraform plan` as the guard's dry-run handler.
