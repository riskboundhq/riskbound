import { Controller, Get, HttpCode, Inject, Post, Res, UseGuards } from '@nestjs/common';
import { ConflictError } from '../../common/errors';
import { EDITION, EnterpriseFeatureError, type EditionInfo } from '../../edition/edition';
import { ALERTS, AlertsService } from '../alerts/alerts.service';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { EVIDENCE, EvidenceService } from './evidence.service';
import { EVIDENCE_SEALING, type EvidenceSealing } from './sealing';

interface Reply {
  setHeader(name: string, value: string): void;
  send(body: string): void;
}

@Controller('v1/events')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class EvidenceController {
  constructor(
    @Inject(EVIDENCE) private readonly evidence: EvidenceService,
    @Inject(EVIDENCE_SEALING) private readonly sealing: EvidenceSealing | null,
    @Inject(EDITION) private readonly edition: EditionInfo,
    @Inject(ALERTS) private readonly alerts: AlertsService,
  ) {}

  // Recomputes the chain, checks every signature and its key's period, and
  // compares the log with its seals.
  @Get('verify')
  async verify(@CurrentPrincipal() principal: Principal) {
    const report = await this.evidence.verify(principal.tenantId);
    if (!report.ok) {
      this.alerts.evidenceCheckFailed(principal.tenantId, {
        broken_at_seq: report.brokenAtSeq ?? null,
        problem: report.problem ?? null,
      });
    }
    return report;
  }

  // The keys that signed the tenant's events, with their periods and the
  // events each signed. Public keys only.
  @Get('keys')
  keys(@CurrentPrincipal() principal: Principal) {
    return this.evidence.keys(principal.tenantId);
  }

  // The tenant's whole evidence log as JSON lines, for
  // scripts/verify-evidence.ts or anyone else to check.
  @Get('export')
  async export(@CurrentPrincipal() principal: Principal, @Res() reply: Reply) {
    const body = await this.evidence.exportLines(principal.tenantId);
    reply.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    reply.setHeader(
      'Content-Disposition',
      `attachment; filename="riskbound-evidence-${principal.tenantId}.jsonl"`,
    );
    reply.send(body);
  }

  // Seals the tenant's unsealed events now, instead of waiting for the
  // schedule. Answers 503 if the store refuses; the schedule retries.
  // Sealing is Enterprise: Community answers 402, Enterprise without a
  // store answers 409.
  @Post('seal')
  @HttpCode(200)
  async seal(@CurrentPrincipal() principal: Principal) {
    if (!this.edition.features.includes('evidence_sealing')) {
      throw new EnterpriseFeatureError('evidence_sealing');
    }
    if (!this.sealing) throw new ConflictError('Evidence sealing is not configured');
    const run = await this.sealing.sealNow(principal.tenantId);
    return { ran: run.ran, sealed: run.sealed };
  }

  // Every seal of the tenant's log, and how sealing is going. Says
  // `enabled: false` when nothing is sealed, in either edition, so the
  // evidence page reads the same.
  @Get('seals')
  async seals(@CurrentPrincipal() principal: Principal) {
    if (!this.sealing) return { enabled: false, status: null, seals: [] };
    return {
      enabled: true,
      store: this.sealing.storeKind,
      location: this.sealing.storeLocation,
      status: await this.sealing.status(principal.tenantId),
      seals: await this.sealing.seals(principal.tenantId),
    };
  }
}
