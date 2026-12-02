import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { DECISION_ATTRIBUTES, startTelemetry } from '../src/modules/telemetry/telemetry';
import { setup, SwitchableSigner } from './helpers';
import { expectNoSecrets, SECRETS } from './span-secrets';

// Spans must say what was decided and never what was asked. Every test here
// sends params full of things that must not leave the process, and checks
// that none of it is in any span.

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

const decisionSpans = () =>
  exporter.getFinishedSpans().filter((s) => s.name === 'riskbound.decision');

describe('decision spans', () => {
  it('records outcome, reasons, policy version, agent and tool for each decision', async () => {
    const t = await setup();
    const allowed = await t.refund(4_000, { ...SECRETS });
    const blocked = await t.refund(90_000, { ...SECRETS });
    const pending = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 48_000, currency: 'USD', ...SECRETS },
      idempotencyKey: 'idem-123',
    });

    const spans = decisionSpans();
    expect(spans).toHaveLength(3);
    expect(spans.map((s) => s.attributes)).toEqual([
      {
        'riskbound.tenant_id': t.tenantId,
        'riskbound.decision_id': allowed.id,
        'riskbound.agent': 'support-bot',
        'riskbound.tool': 'refund',
        'riskbound.outcome': 'allow',
        'riskbound.reasons': allowed.reasons,
        'riskbound.policy_version': 1,
      },
      expect.objectContaining({
        'riskbound.decision_id': blocked.id,
        'riskbound.outcome': 'block',
        'riskbound.reasons': ['refund-hard-cap'],
      }),
      expect.objectContaining({
        'riskbound.decision_id': pending.id,
        'riskbound.outcome': 'ask_human',
      }),
    ]);
    for (const span of spans) {
      expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
      for (const key of Object.keys(span.attributes)) {
        expect(DECISION_ATTRIBUTES).toContain(key);
      }
    }
    expectNoSecrets(exporter.getFinishedSpans());
  });

  it('leaves out the policy version when there is none', async () => {
    const t = await setup({ withPolicy: false });
    await t.refund(4_000, { ...SECRETS });
    const [span] = decisionSpans();
    expect(span!.attributes['riskbound.outcome']).toBe('block');
    expect(span!.attributes['riskbound.reasons']).toEqual(['no_active_policy']);
    expect(span!.attributes).not.toHaveProperty('riskbound.policy_version');
  });

  it('marks a failed decision with the error class only, no message or params', async () => {
    const signer = new SwitchableSigner();
    const t = await setup({ signer });
    signer.failing = true;
    await expect(t.refund(4_000, { ...SECRETS })).rejects.toThrow();
    await expect(t.refund(-5, { ...SECRETS })).rejects.toThrow(/amount_minor/);

    const [unsigned, invalid] = decisionSpans();
    expect(unsigned!.status).toEqual({
      code: SpanStatusCode.ERROR,
      message: 'EvidenceUnavailableError',
    });
    expect(unsigned!.attributes).toEqual({
      'riskbound.tenant_id': t.tenantId,
      'riskbound.agent': 'support-bot',
      'riskbound.tool': 'refund',
      'riskbound.error': 'EvidenceUnavailableError',
    });
    expect(unsigned!.events).toEqual([]);
    expect(invalid!.attributes['riskbound.error']).toBe('InvalidInputError');
    expectNoSecrets(exporter.getFinishedSpans());
  });
});

describe('telemetry config', () => {
  it('registers no exporter unless one is configured', () => {
    expect(startTelemetry('none')).toBeNull();
  });
});
