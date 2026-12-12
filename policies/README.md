# Policy templates

Ready-made Cedar policies for the actions agents most often get wrong. Copy
one, change the limits, and load it into Riskbound.

| Template                          | Tools it guards                                              | What it stops                                                                                |
| --------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| [refunds](refunds/)               | `refund`                                                     | Large refunds. The reference policy from `docs/use-case-refunds.md`                          |
| [payments](payments/)             | `send_payment`, `add_payee`                                  | Large payments, money to new payees, other currencies                                        |
| [purchases](purchases/)           | `create_purchase_order`, `pay_invoice`, `add_vendor`         | Orders from unchecked vendors, invoices nobody ordered, large totals                         |
| [data-export](data-export/)       | `export_customer_data`                                       | Bulk exports, personal data leaving the company                                              |
| [records](records/)               | `bulk_update_records`, `delete_records`                      | Mass changes and deletes, changes to protected tables                                        |
| [email](email/)                   | `send_email`                                                 | Mass mail, attachments to outsiders, denied domains                                          |
| [access](access/)                 | `grant_access`, `revoke_access`                              | Admin grants, agents granting to themselves, long grants                                     |
| [cloud-spend](cloud-spend/)       | `provision_resource`                                         | Costly resources, GPUs, unknown regions                                                      |
| [code-execution](code-execution/) | `run_code`                                                   | Code outside a sandbox, known dangerous commands                                             |
| [outward](outward/)               | `send_reply`, `publish_post`, and two limits for every tool  | Promises, admissions and abuse in what a person outside will read                            |
| [screening](screening/)           | every tool                                                   | Secrets and injected wording in an action or in what a tool sends back; the attack test asks |
| [coding-agents](coding-agents/)   | `shell`, `read_file`, `edit_file`, `web_fetch`, `web_search` | Claude Code and other coding agents: deletes, force pushes, publishing, secrets, credentials |

Three templates model whole support desks, for the industries where agents
already handle money with customers:

| Template                        | Tools it guards                                                                        | What it stops                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [marketplace](marketplace/)     | `issue_refund`, `send_replacement`, `issue_goodwill_credit`, `change_delivery_address` | Large refunds, refund abuse, address changes after shipping                                        |
| [food-delivery](food-delivery/) | `refund_order`, `credit_wallet`, `pay_partner_incentive`, `cancel_order`               | "Not delivered" claims on delivered orders, repeat refunders, costly cancellations. Amounts in INR |
| [ride-hailing](ride-hailing/)   | `adjust_fare`, `waive_cancellation_fee`, `pay_driver_adjustment`, `deactivate_account` | Refunds above the fare, large driver payouts, deactivation without a person                        |

Each folder has three files:

- `<name>.cedar`: the policy.
- `README.md`: what it guards, the params it expects, and how to tune it.
- `cases.json`: example requests and the outcome each one must get.

## How a template decides

Riskbound has four outcomes. A policy grants one of three Cedar actions, and
Riskbound asks about them in this order (`docs/adr/0002`):

| Cedar action        | Outcome if permitted                                                                    |
| ------------------- | --------------------------------------------------------------------------------------- |
| `act`               | `allow`: the action runs                                                                |
| `act_with_approval` | `ask_human`: it waits for a person                                                      |
| `dry_run`           | `dry_run`: only the caller's dry-run handler runs. Offered only when the caller has one |
| none of them        | `block`                                                                                 |

A `forbid` beats every `permit`, so a hard limit is one `forbid` with no
action in its scope. A `forbid` on `Action::"act"` alone sends a request to a
person instead of blocking it (see `cloud-spend`).

The params a guard sends become `context`. Riskbound adds keys of its own,
which a request cannot overwrite: `context.tool`, `context.agent`,
`context.spent_today_minor`, `context.behaviour`, `context.screening`,
`context.exposure` and `context.run`.

### `context.behaviour`: what is normal for this agent

The behaviour model learns each agent's normal from its own accepted actions
and describes every new action against it (docs/adr/0021). It never decides;
a policy can. It is always present, so reading it never errors:

| Key                                                                                                                                                             | Type                          | Meaning                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------- |
| `score`                                                                                                                                                         | number, 0 to 100              | How far the action is from this agent's normal |
| `band`                                                                                                                                                          | `"low"`, `"medium"`, `"high"` | Below 30, below 60, from 60                    |
| `learned`                                                                                                                                                       | boolean                       | False until the agent has 20 accepted actions  |
| `available`                                                                                                                                                     | boolean                       | False if the model could not read the history  |
| `novel_tool`, `rare_tool`, `amount_above_usual`, `amount_far_above_usual`, `amount_above_max`, `new_field`, `new_value`, `unusual_hour`, `unusual_day`, `burst` | boolean                       | Which differences it found                     |

```cedar
// An action far from this agent's normal waits for a person.
@id("unusual-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.behaviour.score >= 60 };

// Money going somewhere new (a new vendor, a new bank account field) asks a
// person, whatever the score. The model cannot rank a new value by meaning;
// a policy can.
@id("new-payee-needs-a-person")
forbid (principal, action == Action::"act", resource == Tool::"pay_invoice")
when { context.behaviour.new_value || context.behaviour.new_field };

// Optional: if the model is down, ask a person rather than allow.
@id("behaviour-unavailable-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { !context.behaviour.available };
```

### `context.exposure`: who the action reaches

Riskbound says what each action exposes outside your organisation
(docs/adr/0047). Your code states it with `exposes` on the guard, or on the
tool in the gateway's config. Otherwise it is read from the tool's name,
which is a guess. It is always present:

| Key                                   | Type    | Meaning                                                                              |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `customer`, `public`, `money`, `data` | boolean | A customer reads it, anyone can see it, it moves or commits money, it sends data out |
| `outward`                             | boolean | A customer or the public                                                             |
| `any`                                 | boolean | Any of the four                                                                      |
| `known`                               | boolean | False when nothing was stated and the name said nothing                              |
| `source`                              | string  | `stated`, `guessed` or `none`                                                        |

```cedar
// A promise to someone outside waits for a person, whatever the tool.
@id("outward-wording-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.exposure.outward && context.screening.wording };
```

The `outward` template uses it.

### `context.screening`: what the action carries

Content screening reads every string in the params, and any text the caller
sends to be screened, and says what it found (docs/adr/0027). It never
decides; a policy can. It is always present, so reading it never errors:

| Key                                                                                        | Type    | Meaning                                                              |
| ------------------------------------------------------------------------------------------ | ------- | -------------------------------------------------------------------- |
| `any`                                                                                      | boolean | A secret, personal data or injected wording was found                |
| `secrets`, `pii`, `injection`                                                              | boolean | Something of that group was found                                    |
| `secret_private_key`, `secret_cloud_key`, `secret_api_token`, `secret_jwt`                 | boolean | Which secret                                                         |
| `pii_email`, `pii_phone`, `pii_card`, `pii_iban`, `pii_ssn`                                | boolean | Which personal data                                                  |
| `injection_override`, `injection_system_prompt`, `injection_role`, `injection_hidden_text` | boolean | Which injected wording                                               |
| `wording`                                                                                  | boolean | The text makes a promise, admits fault or is abusive (docs/adr/0048) |
| `wording_commitment`, `wording_admission`, `wording_abuse`                                 | boolean | Which of the three                                                   |
| `findings`                                                                                 | number  | How many matches of secrets, personal data and injected wording      |
| `truncated`                                                                                | boolean | True if some text was too long or too deep to read                   |

```cedar
// A secret never leaves, whatever the tool.
@id("no-secrets-leave")
forbid (principal, action, resource)
when { context.screening.secrets };

// Text that tries to steer a model waits for a person.
@id("injected-text-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.screening.injection };

// Card numbers do not go out by email.
@id("no-cards-by-email")
forbid (principal, action, resource == Tool::"send_email")
when { context.screening.pii_card };
```

Screening knows fixed patterns. It misses a secret with no telling prefix
and injection that is reworded, and it will find a test card number. Scope
a rule to the tools where a finding matters.

### Rules about what a tool sends back

Injected wording usually reaches an agent in something it read: a page, an
email, the answer of another tool. The gateway has every result screened
before the agent reads it (docs/adr/0037). A rule about results names
`Action::"receive"`:

```cedar
// Injected wording in what a tool sent back never reaches the agent.
@id("no-injected-results")
forbid (principal, action == Action::"receive", resource)
when { context.screening.injection };

// A page the agent read must not hand it a secret.
@id("no-secrets-from-the-web")
forbid (principal, action == Action::"receive", resource == Tool::"fetch_page")
when { context.screening.secrets };
```

- A rule about results sees `context.tool`, `context.agent` and
  `context.screening`. It does not see the params.
- Only rules that name `receive` are asked about results. A rule for
  actions, or for every action, never withholds one.
- With no rule against it a result is delivered. This is the opposite of
  an action, where no rule means block: the tool has already run.
- Withholding a result does not undo what the tool did.

### `context.run`: what this run has used

When an action names its run, as the SDK's run helper and the gateway do,
the policy can read what the agent has used in that run so far
(`docs/adr/0033-run-controls.md`).

| Key           | What it holds                                                      |
| ------------- | ------------------------------------------------------------------ |
| `known`       | `true` when the action named a run                                 |
| `actions`     | Actions checked in the run before this one, whatever their outcome |
| `spent_minor` | What the run has spent, counted as the daily cap counts            |
| `minutes`     | Whole minutes since the run's first checked action                 |

```cedar
// After fifty actions in one run, a person decides.
@id("long-run-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.run.known && context.run.actions >= 50 };

// A payout must be part of a run, so a budget and a stop can reach it.
@id("payout-must-be-in-a-run")
forbid (principal, action, resource == Tool::"payout")
when { !context.run.known };
```

A hard budget for a run, in actions, spend or minutes, is set on the agent
and needs no rule. The run id comes from the caller: these rules hold an
honest agent that loops, not one that makes up a new run for every action.

### `context.passport`: whose agent this is

An action that came from another organisation's agent, admitted on a
passport (ADR 0041), carries what the passport said. Riskbound has checked
it before the policy reads it.

| Field                          | What it is                                                  |
| ------------------------------ | ----------------------------------------------------------- |
| `present`                      | Whether the action came on a passport                       |
| `org`                          | The other organisation's id. Empty without a passport       |
| `agent`                        | The other organisation's name for its agent                 |
| `key_bound`                    | Whether the passport was asked for with the agent's own key |
| `attack_test_run`              | Whether that organisation ever ran an attack test           |
| `attack_test_holds`            | Whether its last one held                                   |
| `attack_test_current`          | Whether its live policy is still the one tested             |
| `attack_test_age_days`         | How old that test is                                        |
| `decisions_30d`, `blocked_30d` | What the agent asked for in 30 days                         |

```cedar
@id("visitors-need-a-passport")
forbid (principal == Agent::"visitors", action, resource)
when { !context.passport.present };

@id("visitors-need-a-recent-test-that-held")
forbid (principal == Agent::"visitors", action, resource)
when {
  context.passport.present &&
  !(context.passport.attack_test_holds && context.passport.attack_test_age_days <= 30)
};
```

With no passport every field is there: `present` is false, the texts are
empty and the numbers are zero. A passport says what Riskbound held about
the agent when it signed. It is not a promise about what the agent does.

## Rules every template follows

- **Amounts are whole numbers in minor units** (`amount_minor: 48000` is
  $480.00). Cedar has no floats, and Riskbound refuses fractions.
- **A missing param blocks.** If a policy reads a param the request did not
  send, Cedar cannot evaluate it and Riskbound blocks with `policy_error`. The
  agent must send every param the template lists.
- **Every policy is scoped to its tool**, so templates combine into one
  policy set without touching each other. Ids are unique across the library.
- **No rule means block.** A tool no policy mentions is blocked with
  `no_matching_policy`.

## Load a template

A tenant has one live policy set. To use several templates, join them into
one file. These commands store a new version and make it live. They need an
admin key (`npm run db:seed:dev` prints one) and `jq`.

```bash
export RISKBOUND_ADMIN_KEY=rb_admin_...
cat policies/refunds/refunds.cedar policies/payments/payments.cedar \
  | jq -Rs '{source: ., note: "refunds and payments templates"}' \
  | curl -s -X POST "http://localhost:8200/v1/policies" \
      -H "authorization: Bearer $RISKBOUND_ADMIN_KEY" -H 'content-type: application/json' -d @-
```

The answer has a `version`. Nothing changes until you make it live:

```bash
curl -s -X POST "http://localhost:8200/v1/policies/2/activate" \
  -H "authorization: Bearer $RISKBOUND_ADMIN_KEY" -H 'content-type: application/json' \
  -d '{"actor": "you@example.com"}'
```

A new version replaces the old one. Policies are never edited in place.

## Try a change before it goes live

`/v1/policies/simulate` answers one request against a draft and the live
policy, and records nothing:

```bash
jq -Rs '{source: ., agent: "support-bot", tool: "send_payment",
         params: {amount_minor: 250000, currency: "USD", payee_is_new: true}}' \
  policies/payments/payments.cedar \
  | curl -s -X POST "http://localhost:8200/v1/policies/simulate" \
      -H "authorization: Bearer $RISKBOUND_ADMIN_KEY" -H 'content-type: application/json' -d @-
```

Once agents are running, replay answers the wider question: what would
this file have decided for everything they asked for lately? It reads the
decision log and records nothing (`docs/adr/0031`):

```bash
riskbound policy replay policies/payments/payments.cedar --days 30
```

It prints how many decisions would change and how, such as `12 allow ->
ask_human`, with the rule behind each. Run it before you make a changed
policy live.

## Test a template

`test/policy-templates.spec.ts` runs every `cases.json` through the real
policy engine, alone and with all templates joined. CI runs it. After you
change a limit, change the cases to match and run:

```bash
npx vitest run test/policy-templates.spec.ts
```

A case looks like this. `reasons` lists the policy ids that decided it.
`dry_run_supported`, `spent_today_minor` and `agent` are optional.

```json
{
  "name": "a $480 refund waits for a person",
  "tool": "refund",
  "params": { "amount_minor": 48000, "currency": "USD" },
  "expect": { "outcome": "ask_human", "reasons": ["refund-needs-approval"] }
}
```

## What policy does not cover

The daily spend cap and the rate limit are settings on the agent
(`POST /v1/agents`), not policy text, because they depend on history. Pause,
kill and the tenant kill switch also sit outside policy. All of them block
before policy is asked.
