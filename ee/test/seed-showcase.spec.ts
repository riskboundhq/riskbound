import path from 'node:path';
import { seedShowcase, type ShowcaseReport } from '../../scripts/seed-showcase';
import { createTenant } from '../../src/db/create-tenant';
import { EnvEditionGate } from '../../src/edition/edition-gate';
import { loadEdition } from '../../src/edition/load-edition';
import { httpCall, useApi } from '../../test/api-harness';

// The showcase seed on an Enterprise server: Insure can show exposure, the
// indicative price and an insurer pack. The Community run is in
// test/seed-showcase.spec.ts.

const h = useApi({
  edition: () => loadEdition(new EnvEditionGate({ RISKBOUND_EE: '1' })),
  env: { APPROVAL_TTL_SECONDS: 8 },
});

let report: ShowcaseReport;
let adminKey: string;

beforeAll(async () => {
  adminKey = (await createTenant(h.db, 'Demo Retail Co')).adminKey;
  report = await seedShowcase({
    apiUrl: h.baseUrl,
    adminKey,
    policiesDir: path.resolve(__dirname, '../../policies'),
    quick: true,
    log: () => undefined,
  });
}, 180_000);

describe('seed-showcase on Enterprise', () => {
  it('gives Insure exposure, a price and a signed pack', async () => {
    expect(report.edition).toBe('enterprise');
    expect(report.insure!.exposureAgents).toBeGreaterThanOrEqual(4);
    expect(report.insure!.indicativeAnnualMinor).toBeGreaterThan(0);

    const pack = await httpCall(h.baseUrl, 'GET', '/v1/insure/pack', { key: adminKey });
    expect(pack.status).toBe(200);
    expect(pack.body.signature).toBeTruthy();
    expect(report.evidence.ok).toBe(true);
  });
});
