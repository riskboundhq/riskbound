import type { Clock } from '../../../src/common/clock';
import type { Env } from '../../../src/config/env';
import type { Db } from '../../../src/db/types';
import type {
  EvidenceSealing,
  SealRecord,
  SealReport,
  SealStatus,
} from '../../../src/modules/evidence/sealing';
import type { EvidenceEvent } from '../../../src/modules/evidence/verify';
import { createSealStore } from './create-seal-store';
import { checkSeals } from './seal-check';
import { SealScheduler } from './seal-scheduler';
import { SealService } from './seal.service';

// Fills Community's sealing port (src/modules/evidence/sealing.ts) with the
// seal service and its schedule. See docs/adr/0009 and docs/adr/0018.
export class SealServiceSealing implements EvidenceSealing {
  constructor(
    readonly service: SealService,
    private readonly scheduler: SealScheduler | null = null,
  ) {}

  get storeKind(): string {
    return this.service.store.kind;
  }

  get storeLocation(): string {
    return this.service.store.location;
  }

  async check(tenantId: string, events: EvidenceEvent[]): Promise<SealReport> {
    return checkSeals({
      tenantId,
      events,
      seals: await this.service.seals(tenantId),
      status: await this.service.status(tenantId),
      store: this.service.store,
      prefix: this.service.options.prefix,
    });
  }

  seals(tenantId: string): Promise<SealRecord[]> {
    return this.service.seals(tenantId);
  }

  status(tenantId: string): Promise<SealStatus | null> {
    return this.service.status(tenantId);
  }

  sealNow(tenantId: string) {
    return this.service.sealTenant(tenantId);
  }

  start(): void {
    this.scheduler?.start();
  }

  async stop(): Promise<void> {
    await this.scheduler?.stop();
  }
}

// From config. Null when EVIDENCE_SEALER is "none", the default.
export function createEvidenceSealing(
  env: Env,
  db: Db,
  clock: Clock,
): SealServiceSealing | null {
  const store = createSealStore(env);
  if (!store) return null;
  const service = new SealService(db, store, clock, {
    prefix: env.EVIDENCE_SEAL_PREFIX,
    retentionDays: env.EVIDENCE_SEAL_RETENTION_DAYS,
    maxEventsPerSeal: env.EVIDENCE_SEAL_MAX_EVENTS,
  });
  return new SealServiceSealing(
    service,
    new SealScheduler(service, env.EVIDENCE_SEAL_INTERVAL_SECONDS),
  );
}
