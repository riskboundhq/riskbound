import { EvidenceService } from '../../src/modules/evidence/evidence.service';
import { setup as communitySetup } from '../../test/helpers';
import { SealServiceSealing } from '../src/sealing/evidence-sealing';
import { InMemorySealStore, type SealStore } from '../src/sealing/seal-store';
import { SealService } from '../src/sealing/seal.service';

// The Community test setup (test/helpers.ts), plus evidence sealing. Seals
// go to an in-memory store unless `sealStore` says otherwise; nothing is
// sealed until a test calls `sealing.sealTenant`.
export async function setup(
  options: Parameters<typeof communitySetup>[0] & { sealStore?: SealStore | null } = {},
) {
  const { sealStore: given, ...rest } = options;
  const t = await communitySetup(rest);
  const sealStore = given === undefined ? new InMemorySealStore() : given;
  const sealing = sealStore
    ? new SealService(t.appDb, sealStore, t.clock, {
        prefix: 'evidence/',
        retentionDays: 2557,
        maxEventsPerSeal: 10_000,
      })
    : null;
  const evidence = new EvidenceService(
    t.appDb,
    t.signingKeys,
    t.clock,
    sealing ? new SealServiceSealing(sealing) : null,
  );
  return { ...t, sealStore, sealing, evidence };
}
