import { trace } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { expectNoSecrets, SECRETS } from '../../test/span-secrets';
import { setup } from './helpers';

// The seal span (Enterprise). The Community half is test/telemetry.spec.ts:
// spans must say what was decided and never what was asked.

const exporter = new InMemorySpanExporter();

beforeAll(() => {
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  );
});

afterAll(() => {
  trace.disable();
});

beforeEach(() => exporter.reset());

describe('sealing spans', () => {
  it('records a span per seal with the tenant and the sequence range only', async () => {
    const t = await setup();
    await t.refund(4_000, { ...SECRETS });
    await t.sealing!.sealTenant(t.tenantId);
    const seal = exporter.getFinishedSpans().filter((s) => s.name === 'riskbound.seal');
    expect(seal.map((s) => s.attributes)).toEqual([
      {
        'riskbound.tenant_id': t.tenantId,
        'riskbound.seal.first_seq': 1,
        'riskbound.seal.last_seq': 2,
        'riskbound.seal.result': 'sealed',
      },
      { 'riskbound.tenant_id': t.tenantId, 'riskbound.seal.result': 'nothing' },
    ]);
    expectNoSecrets(exporter.getFinishedSpans());
  });
});
