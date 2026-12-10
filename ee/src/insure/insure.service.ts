import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Clock } from '../../../src/common/clock';
import {
  decisions,
  tenants,
  type DecisionStatus,
  type Outcome,
} from '../../../src/db/schema';
import type { Db } from '../../../src/db/types';
import type {
  EvidenceService,
  VerifyReport,
} from '../../../src/modules/evidence/evidence.service';
import type { EventSigner } from '../../../src/modules/evidence/signer';
import type { LossesService } from '../../../src/modules/losses/losses.service';
import type { PolicyStore } from '../../../src/modules/policy/policy.store';
import type { RiskScore } from '../../../src/modules/watch/risk-score';
import type {
  AgentInventory,
  WatchService,
} from '../../../src/modules/watch/watch.service';
import { actionTypeOf, describeBaseRates, type BaseRateTable } from './base-rates';
import { levers, type Lever } from './levers';
import { DISCLAIMER, PACK_FORMAT, PACK_VERSION, signPack, type SignedPack } from './pack';
import {
  perActionAtMost,
  perActionWithoutPerson,
  toolLimits,
  type ToolPolicyLimits,
} from './policy-limits';
import {
  NO_LOSSES,
  type PriceInput,
  type PriceResult,
  type PricingAgent,
  type PricingEvidence,
  type PricingLosses,
  type RiskPriceModel,
} from './price-model';

export const INSURE = Symbol('INSURE');

const DAY_MS = 24 * 60 * 60 * 1000;
// Actions that ran: allowed with no person, or approved by one.
const RAN: DecisionStatus[] = ['allowed', 'approved', 'executed', 'failed'];
const DEFAULT_CURRENCY = 'USD';

export interface ToolExposure {
  tool: string;
  // A guess from the tool name, shown so it can be argued with.
  actionType: string;
  requests: number;
  outcomes: Record<Outcome, number>;
  movesMoney: boolean;
  // Money the actions that ran moved, per currency, in minor units.
  moved: { currency: string; totalMinor: number; maxMinor: number; actions: number }[];
  ranActions: number;
  // Money asked for, blocked requests included, per currency.
  asked: { currency: string; totalMinor: number; maxMinor: number; count: number }[];
  policy: ToolPolicyLimits;
  // Null means no limit was found in policy.
  perActionWithoutPersonMinor: number | null;
  perActionAtMostMinor: number | null;
}

export interface AgentExposure {
  key: string;
  name: string | null;
  registered: boolean;
  status: AgentInventory['status'];
  tools: ToolExposure[];
  // What the agent can move, from its limits and the live policy.
  money: {
    dailySpendCapMinor: number | null;
    // The daily cap for a year. Null when there is no cap: no ceiling.
    yearlyCeilingMinor: number | null;
    // Largest over its money tools. Null when any has no limit.
    perActionWithoutPersonMinor: number | null;
    perActionAtMostMinor: number | null;
  };
  volumes: {
    requests: number;
    historyDays: number;
    outcomes: Record<Outcome, number>;
    statuses: AgentInventory['statuses'];
    results: AgentInventory['results'];
    via: AgentInventory['via'];
    firstSeenAt: string | null;
    lastSeenAt: string | null;
  };
  incidents: {
    blocked: { policy: number; control: number; error: number };
    failed: number;
    rejected: number;
    expired: number;
    // Pause, kill or the tenant kill switch, ever, for this agent or all.
    stopControlUses: number;
  };
  controls: {
    ratePerMinute: number | null;
    dailySpendCapMinor: number | null;
    gatewayShare: number;
    approvalsAsked: number;
    policyCoveredTools: string[];
    policyUncoveredTools: string[];
  };
  watch: {
    method: string;
    overall: number | null;
    band: RiskScore['band'];
    missing: string[];
    parts: { name: string; score: number | null; enough: boolean; weight: number }[];
  };
}

export interface Exposure {
  window: { start: string; end: string; days: number };
  currency: string;
  policyVersion: number | null;
  agents: AgentExposure[];
}

export interface PriceSummary {
  window: Exposure['window'];
  disclaimer: string;
  price: PriceResult;
  levers: Lever[];
  generatedAt: string;
}

// Phase 6, Insure. Reads what Watch, policy and evidence already hold, and
// changes nothing. Riskbound does not carry risk or sell insurance: this
// hands partner insurers a priced, evidenced picture. See docs/adr/0014.
export class InsureService {
  constructor(
    private readonly deps: {
      db: Db;
      watch: WatchService;
      policies: PolicyStore;
      evidence: EvidenceService;
      model: RiskPriceModel;
      rates: BaseRateTable;
      // What the organisation recorded as lost (ADR 0043).
      losses: LossesService;
      // Null when the server signs nothing (development only).
      signer: EventSigner | null;
      clock: Clock;
    },
  ) {}

  async exposure(tenantId: string, windowDays: number): Promise<Exposure> {
    return (await this.gather(tenantId, windowDays, false)).exposure;
  }

  async price(tenantId: string, windowDays: number): Promise<PriceSummary> {
    const g = await this.gather(tenantId, windowDays, true);
    return {
      window: g.exposure.window,
      disclaimer: DISCLAIMER,
      price: this.deps.model.price(g.input),
      levers: levers(this.deps.model, g.input),
      generatedAt: this.deps.clock().toISOString(),
    };
  }

  async pack(tenantId: string, windowDays: number): Promise<SignedPack<InsurerPack>> {
    const g = await this.gather(tenantId, windowDays, true);
    const { db, model, rates, signer, clock } = this.deps;
    const [tenant] = await db
      .select({ killSwitch: tenants.killSwitch })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    const key = signer ? await signer.publicKey() : null;
    const v = g.verify!;
    const pack: InsurerPack = {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      generated_at: clock().toISOString(),
      tenant_id: tenantId,
      window: g.exposure.window,
      currency: g.exposure.currency,
      disclaimer: DISCLAIMER,
      inventory: g.exposure.agents.map((a) => ({
        key: a.key,
        name: a.name,
        registered: a.registered,
        status: a.status,
        tools: a.tools,
        money: a.money,
        volumes: a.volumes,
      })),
      controls: {
        tenant: {
          kill_switch_available: true,
          kill_switch_on: tenant?.killSwitch ?? false,
          policy_version: g.exposure.policyVersion,
          evidence_signer_key_id: key?.keyId ?? null,
          evidence_sealing: v.seals.enabled,
        },
        agents: g.exposure.agents.map((a) => ({ key: a.key, ...a.controls })),
      },
      track_record: {
        loss_data:
          'recorded by the organisation itself, not audited by Riskbound or anyone else',
        losses: g.losses.map((f) => ({
          agent: f.agent,
          currency: f.currency,
          losses: f.losses,
          not_checked: f.notChecked,
          gross_minor: f.grossMinor,
          recovered_minor: f.recoveredMinor,
          net_minor: f.netMinor,
          moved_minor: f.movedMinor,
          ran_actions: f.ranActions,
          loss_rate_bps: f.lossRateBps,
          by_kind: f.byKind.map((k) => ({
            kind: k.kind,
            losses: k.losses,
            net_minor: k.netMinor,
          })),
        })),
        agents: g.exposure.agents.map((a) => ({
          key: a.key,
          history_days: a.volumes.historyDays,
          requests: a.volumes.requests,
          results: a.volumes.results,
          incidents: a.incidents,
          watch: a.watch,
        })),
      },
      price: model.price(g.input),
      levers: levers(model, g.input),
      base_rates: describeBaseRates(rates),
      evidence: {
        ok: v.ok,
        checked: v.checked,
        problem: v.problem,
        broken_at_seq: v.brokenAtSeq,
        chain: v.chain,
        signatures: v.signatures,
        fully_signed: v.fullySigned,
        seals: {
          enabled: v.seals.enabled,
          count: v.seals.count,
          sealed_through_seq: v.seals.sealedThroughSeq,
          unsealed: v.seals.unsealed,
          findings: v.seals.findings,
        },
      },
    };
    return signPack(pack, signer);
  }

  // Everything the exposure, price and pack need, read once.
  private async gather(tenantId: string, windowDays: number, withEvidence: boolean) {
    const { db, watch, policies, evidence, rates, clock } = this.deps;
    const now = clock();
    const assessed = await watch.assess(tenantId, windowDays);
    const since = new Date(assessed.window.start);
    const active = await policies.getActive(tenantId);
    const rules = active?.parsed.policies ?? null;

    // Money moved by actions that ran, per agent, tool and currency.
    const ranRows = await db
      .select({
        agent: decisions.agentKey,
        tool: decisions.tool,
        currency: decisions.currency,
        n: sql<number>`count(*)::int`,
        withAmount: sql<number>`count(${decisions.amountMinor})::int`,
        total: sql<unknown>`coalesce(sum(${decisions.amountMinor}), 0)`,
        max: sql<unknown>`max(${decisions.amountMinor})`,
      })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          gte(decisions.createdAt, since),
          inArray(decisions.status, RAN),
        ),
      )
      .groupBy(decisions.agentKey, decisions.tool, decisions.currency);

    // The pricing currency is the one most money moved in. Others are left
    // out and named, never converted.
    const byCurrency = new Map<string, number>();
    for (const r of ranRows) {
      if (r.withAmount === 0) continue;
      const c = r.currency ?? 'unknown';
      byCurrency.set(c, (byCurrency.get(c) ?? 0) + Number(r.total));
    }
    const currency =
      [...byCurrency.entries()].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
      )[0]?.[0] ?? DEFAULT_CURRENCY;

    const agents: AgentExposure[] = [];
    const pricing: PricingAgent[] = [];
    const excluded = new Map<string, { amountMinor: number; actions: number }>();

    // What the organisation recorded as lost in the window. The price reads
    // the losses in the pricing currency. The pack carries all of them.
    const recorded = await this.deps.losses.figures(tenantId, windowDays);
    const lossesOf = (agent: string): PricingLosses => {
      const f = recorded.find((r) => r.agent === agent && r.currency === currency);
      return f
        ? {
            count: f.losses,
            notChecked: f.notChecked,
            grossMinor: f.grossMinor,
            recoveredMinor: f.recoveredMinor,
            netMinor: f.netMinor,
          }
        : NO_LOSSES;
    };

    for (const { inventory: inv, score } of assessed.agents) {
      const historyDays = inv.firstSeenAt
        ? Math.max(
            1,
            Math.min(
              windowDays,
              Math.ceil((now.getTime() - new Date(inv.firstSeenAt).getTime()) / DAY_MS),
            ),
          )
        : 0;
      const tools: ToolExposure[] = inv.tools.map((t) => {
        const ran = ranRows.filter((r) => r.agent === inv.key && r.tool === t.tool);
        const moved = ran
          .filter((r) => r.withAmount > 0)
          .map((r) => ({
            currency: r.currency ?? 'unknown',
            totalMinor: Number(r.total),
            maxMinor: Number(r.max),
            actions: r.withAmount,
          }))
          .sort((a, b) => a.currency.localeCompare(b.currency));
        const limits = toolLimits(rules, t.tool, inv.key);
        const movesMoney =
          t.amounts.length > 0 ||
          limits.autoAllow.upToMinor !== null ||
          limits.approval.upToMinor !== null ||
          limits.hardCapMinor !== null;
        return {
          tool: t.tool,
          actionType: actionTypeOf(rates, t.tool).type,
          requests: t.requests,
          outcomes: t.outcomes,
          movesMoney,
          moved,
          ranActions: ran.reduce((s, r) => s + r.n, 0),
          asked: t.amounts.map((a) => ({
            currency: a.currency,
            totalMinor: a.totalMinor,
            maxMinor: a.maxMinor,
            count: a.count,
          })),
          policy: limits,
          perActionWithoutPersonMinor: perActionWithoutPerson(limits),
          perActionAtMostMinor: perActionAtMost(limits),
        };
      });

      for (const t of tools) {
        for (const m of t.moved) {
          if (m.currency === currency) continue;
          const x = excluded.get(m.currency) ?? { amountMinor: 0, actions: 0 };
          x.amountMinor += m.totalMinor;
          x.actions += m.actions;
          excluded.set(m.currency, x);
        }
      }

      const moneyTools = tools.filter((t) => t.movesMoney);
      const maxOrNull = (xs: (number | null)[]) =>
        xs.length === 0 || xs.includes(null) ? null : Math.max(...(xs as number[]));
      const si = score.inputs;
      const gatewayShare = inv.requests > 0 ? inv.via.gateway / inv.requests : 0;
      const exposure: AgentExposure = {
        key: inv.key,
        name: inv.name,
        registered: inv.registered,
        status: inv.status,
        tools,
        money: {
          dailySpendCapMinor: inv.dailySpendCapMinor,
          yearlyCeilingMinor:
            inv.dailySpendCapMinor === null ? null : inv.dailySpendCapMinor * 365,
          perActionWithoutPersonMinor:
            moneyTools.length === 0
              ? 0
              : maxOrNull(moneyTools.map((t) => t.perActionWithoutPersonMinor)),
          perActionAtMostMinor:
            moneyTools.length === 0
              ? 0
              : maxOrNull(moneyTools.map((t) => t.perActionAtMostMinor)),
        },
        volumes: {
          requests: inv.requests,
          historyDays,
          outcomes: inv.outcomes,
          statuses: inv.statuses,
          results: inv.results,
          via: inv.via,
          firstSeenAt: inv.firstSeenAt,
          lastSeenAt: inv.lastSeenAt,
        },
        incidents: {
          blocked: si.blocks,
          failed: inv.results.failed,
          rejected: inv.approvals.rejected,
          expired: inv.approvals.expired,
          stopControlUses: si.stopControlUses,
        },
        controls: {
          ratePerMinute: inv.ratePerMinute,
          dailySpendCapMinor: inv.dailySpendCapMinor,
          gatewayShare,
          approvalsAsked: inv.outcomes.ask_human,
          policyCoveredTools: si.policy.coveredTools,
          policyUncoveredTools: si.policy.uncoveredTools,
        },
        watch: {
          method: score.method,
          overall: score.overall,
          band: score.band,
          missing: score.missing,
          parts: score.parts.map((p) => ({
            name: p.name,
            score: p.score,
            enough: p.enough,
            weight: p.weight,
          })),
        },
      };
      agents.push(exposure);

      pricing.push({
        key: inv.key,
        historyDays,
        requests: inv.requests,
        tools: tools.map((t) => {
          const inCur = t.moved.find((m) => m.currency === currency);
          return {
            tool: t.tool,
            actionType: t.actionType,
            ranActions: t.ranActions,
            ranAmountMinor: inCur?.totalMinor ?? 0,
            maxRanMinor: inCur?.maxMinor ?? null,
            movesMoney: t.movesMoney,
            limits: t.policy,
          };
        }),
        dailySpendCapMinor: inv.dailySpendCapMinor,
        ratePerMinute: inv.ratePerMinute,
        gatewayShare,
        stopControlUses: si.stopControlUses,
        losses: lossesOf(inv.key),
        watch: {
          method: score.method,
          overall: score.overall,
          enough: score.enough,
          parts: exposure.watch.parts,
        },
      });
    }

    const exposure: Exposure = {
      window: assessed.window,
      currency,
      policyVersion: active?.version ?? null,
      agents,
    };

    // The evidence check reads the whole log, so only the price and the
    // pack ask for it.
    const verify = withEvidence ? await evidence.verify(tenantId) : null;
    const input: PriceInput = {
      currency,
      windowDays,
      agents: pricing,
      evidence: verify ? pricingEvidence(verify) : UNCHECKED_EVIDENCE,
      excludedCurrencies: [...excluded.entries()]
        .map(([c, x]) => ({ currency: c, ...x }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    };
    return { exposure, input, verify, losses: recorded };
  }
}

// Used only by the exposure view, which prices nothing.
const UNCHECKED_EVIDENCE: PricingEvidence = {
  ok: false,
  problem: 'not checked',
  fullySigned: false,
  signedEvents: 0,
  unsignedEvents: 0,
  sealing: { enabled: false, findings: 0, sealedThroughSeq: null, unsealedEvents: 0 },
};

function pricingEvidence(v: VerifyReport): PricingEvidence {
  return {
    ok: v.ok,
    problem: v.problem,
    fullySigned: v.fullySigned,
    signedEvents: v.signatures.signed,
    unsignedEvents: v.signatures.unsigned,
    sealing: {
      enabled: v.seals.enabled,
      findings: v.seals.findings.length,
      sealedThroughSeq: v.seals.sealedThroughSeq,
      unsealedEvents: v.seals.unsealed?.count ?? 0,
    },
  };
}

export interface InsurerPack {
  format: typeof PACK_FORMAT;
  version: typeof PACK_VERSION;
  generated_at: string;
  tenant_id: string;
  window: Exposure['window'];
  currency: string;
  disclaimer: string;
  inventory: Pick<
    AgentExposure,
    'key' | 'name' | 'registered' | 'status' | 'tools' | 'money' | 'volumes'
  >[];
  controls: {
    tenant: {
      kill_switch_available: boolean;
      kill_switch_on: boolean;
      policy_version: number | null;
      evidence_signer_key_id: string | null;
      evidence_sealing: boolean;
    };
    agents: ({ key: string } & AgentExposure['controls'])[];
  };
  track_record: {
    loss_data: string;
    // What was recorded as lost in the window, for each agent and currency.
    losses: {
      agent: string;
      currency: string;
      losses: number;
      not_checked: number;
      gross_minor: number;
      recovered_minor: number;
      net_minor: number;
      moved_minor: number;
      ran_actions: number;
      loss_rate_bps: number | null;
      by_kind: { kind: string; losses: number; net_minor: number }[];
    }[];
    agents: {
      key: string;
      history_days: number;
      requests: number;
      results: AgentExposure['volumes']['results'];
      incidents: AgentExposure['incidents'];
      watch: AgentExposure['watch'];
    }[];
  };
  price: PriceResult;
  levers: Lever[];
  base_rates: ReturnType<typeof describeBaseRates>;
  evidence: {
    ok: boolean;
    checked: number;
    problem: string | null;
    broken_at_seq: number | null;
    chain: VerifyReport['chain'];
    signatures: VerifyReport['signatures'];
    fully_signed: boolean;
    seals: {
      enabled: boolean;
      count: number;
      sealed_through_seq: number | null;
      unsealed: VerifyReport['seals']['unsealed'];
      findings: VerifyReport['seals']['findings'];
    };
  };
}
