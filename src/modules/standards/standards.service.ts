import type { Clock } from '../../common/clock';
import { EvidenceUnavailableError, NotFoundError } from '../../common/errors';
import type { EventSigner } from '../evidence/signer';
import { CONTROLS, readControl } from './controls';
import type { EvidenceCollector } from './evidence-collector';
import { FRAMEWORKS, findFramework } from './frameworks';
import {
  DISCLAIMER,
  PACK_FORMAT,
  SIGNED_MESSAGE,
  frameworkInfo,
  itemEvidenceStatus,
  packDigest,
  type EvidenceStatus,
  type SignedPack,
  type StandardsReport,
} from './pack';
import type { ControlId, Coverage, Framework } from './types';

export const STANDARDS = Symbol('STANDARDS');

const DAY_MS = 24 * 60 * 60 * 1000;

// Standards packs: a framework's items, the Riskbound controls mapped to
// them, and what a tenant's records show for each, over a window. Reads
// only. See docs/adr/0013.
export class StandardsService {
  constructor(
    private readonly collector: EvidenceCollector,
    // Null when this server signs nothing. Then packs are unsigned and say so.
    private readonly signer: EventSigner | null,
    private readonly clock: Clock,
  ) {}

  list() {
    return {
      disclaimer: DISCLAIMER,
      frameworks: FRAMEWORKS.map((f) => ({
        ...frameworkInfo(f),
        items: f.items.length,
        coverage: countCoverage(f),
      })),
    };
  }

  async report(
    tenantId: string,
    frameworkId: string,
    windowDays: number,
  ): Promise<StandardsReport> {
    const framework = findFramework(frameworkId);
    if (!framework) throw new NotFoundError(`framework ${frameworkId}`);
    const to = this.clock();
    const from = new Date(to.getTime() - windowDays * DAY_MS);
    const evidence = await this.collector.collect(tenantId, { from, to });

    const used = [...new Set(framework.items.flatMap((i) => i.controls))].sort();
    const controls = used.map((id) => ({
      ...readControl(id, evidence),
      name: CONTROLS[id].name,
      what: CONTROLS[id].what,
      where: CONTROLS[id].where,
    }));
    const statusOf = new Map(controls.map((c) => [c.control, c.status]));

    const items = framework.items.map((i) => ({
      id: i.id,
      ref: i.ref,
      title: i.title,
      group: i.group,
      coverage: i.coverage,
      controls: i.controls,
      why: i.why,
      gaps: i.gaps,
      unsure: i.unsure,
      evidenceStatus: itemEvidenceStatus(
        i.coverage,
        i.controls.map((c: ControlId) => statusOf.get(c)!),
      ),
    }));
    const evidenceCounts: Record<EvidenceStatus, number> = {
      backed: 0,
      partly_backed: 0,
      no_activity: 0,
      failing: 0,
      not_applicable: 0,
    };
    for (const i of items) evidenceCounts[i.evidenceStatus] += 1;

    return {
      format: PACK_FORMAT,
      disclaimer: DISCLAIMER,
      framework: frameworkInfo(framework),
      tenantId,
      generatedAt: to.toISOString(),
      window: { from: from.toISOString(), to: to.toISOString(), days: windowDays },
      summary: {
        items: items.length,
        coverage: countCoverage(framework),
        evidence: evidenceCounts,
      },
      controls,
      items,
      evidenceLog: { ...evidence.verify, seals: evidence.seals },
    };
  }

  // The report, signed with the server's evidence key. If a signer is
  // configured and signing fails, no pack is handed out: an unsigned pack
  // could be passed off as a signed one that lost its signature.
  async exportPack(
    tenantId: string,
    frameworkId: string,
    windowDays: number,
  ): Promise<SignedPack> {
    const pack = await this.report(tenantId, frameworkId, windowDays);
    if (!this.signer) return { pack, signature: null };
    const digest = packDigest(pack);
    try {
      const [signed, key] = await Promise.all([
        this.signer.sign(digest),
        this.signer.publicKey(),
      ]);
      return {
        pack,
        signature: {
          signedMessage: SIGNED_MESSAGE,
          digestSha256: digest.toString('hex'),
          algorithm: signed.algorithm,
          keyId: signed.keyId,
          signature: signed.signature,
          publicKeyPem: key.publicKeyPem,
        },
      };
    } catch (err) {
      console.error('standards pack signing failed', err);
      throw new EvidenceUnavailableError('The standards pack could not be signed');
    }
  }
}

function countCoverage(f: Framework): Record<Coverage, number> {
  const counts: Record<Coverage, number> = { full: 0, partial: 0, none: 0 };
  for (const i of f.items) counts[i.coverage] += 1;
  return counts;
}
