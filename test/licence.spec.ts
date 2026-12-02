import { generateKeyPairSync, sign } from 'node:crypto';
import { LicenceEditionGate } from '../src/edition/edition-gate';
import {
  checkLicence,
  LICENCE_PREFIX,
  LICENCE_PUBLIC_KEYS,
  type LicencePayload,
} from '../src/edition/licence';

// The Enterprise licence check (docs/adr/0020). Every way a licence can be
// wrong must decide Community, never Enterprise.

const NOW = new Date('2026-12-02T12:00:00.000Z');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const KEYS = { 'test-1': publicKey };

function payload(over: Partial<LicencePayload> = {}): LicencePayload {
  return {
    v: 1,
    kid: 'test-1',
    sub: 'Acme Bank',
    edition: 'enterprise',
    features: ['sso', 'kms_signing', 'evidence_sealing', 'insure'],
    iat: '2026-12-01T00:00:00.000Z',
    exp: '2027-12-01T00:00:00.000Z',
    ...over,
  };
}

function token(p: unknown, key = privateKey): string {
  const body = Buffer.from(JSON.stringify(p), 'utf8').toString('base64url');
  const sig = sign(null, Buffer.from(`${LICENCE_PREFIX}.${body}`, 'ascii'), key).toString(
    'base64url',
  );
  return `${LICENCE_PREFIX}.${body}.${sig}`;
}

const gate = (env: NodeJS.ProcessEnv) =>
  new LicenceEditionGate(env, () => NOW, KEYS).decide();

describe('checking a licence', () => {
  it('accepts a valid, unexpired Enterprise licence', () => {
    const result = checkLicence(token(payload()), NOW, KEYS);
    expect(result).toMatchObject({ ok: true, payload: { sub: 'Acme Bank' } });
  });

  it.each([
    [
      'an expired licence',
      token(payload({ exp: '2026-11-30T00:00:00.000Z' })),
      /expired on/,
    ],
    [
      'a licence not valid yet',
      token(payload({ iat: '2027-01-01T00:00:00.000Z' })),
      /not valid until/,
    ],
    [
      'a licence signed by someone else',
      token(payload(), other.privateKey),
      /does not verify/,
    ],
    [
      'a licence for another edition',
      token(payload({ edition: 'community' as 'enterprise' })),
      /not enterprise/,
    ],
    ['an unknown key id', token(payload({ kid: 'nope' })), /unknown key \(nope\)/],
    [
      'a payload missing fields',
      token({ v: 1, kid: 'test-1' }),
      /missing required fields/,
    ],
    ['bad dates', token(payload({ exp: 'soon' })), /dates are not valid/],
    ['the wrong prefix', token(payload()).replace(/^rbl1/, 'rbl2'), /format/],
    ['two parts only', 'rbl1.abc', /format/],
    ['an empty string', '', /format/],
    ['characters a licence never has', 'rbl1.a b.c', /characters/],
  ])('refuses %s', (_name, value, reason) => {
    const result = checkLicence(value, NOW, KEYS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });

  it('refuses a licence whose payload was changed after signing', () => {
    const good = token(payload());
    const [prefix, , sig] = good.split('.');
    const longer = Buffer.from(
      JSON.stringify(payload({ exp: '2099-01-01T00:00:00.000Z' })),
    ).toString('base64url');
    expect(checkLicence(`${prefix}.${longer}.${sig}`, NOW, KEYS)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/does not verify/),
    });
  });

  it('never puts the licence in its reason', () => {
    const bad = token(payload(), other.privateKey);
    const result = checkLicence(bad, NOW, KEYS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain(bad.split('.')[2]);
  });

  it('ships at least one real public key', () => {
    expect(Object.keys(LICENCE_PUBLIC_KEYS).length).toBeGreaterThan(0);
    // A licence signed with a throwaway key is refused by the shipped keys.
    expect(checkLicence(token(payload({ kid: 'rbl-2026-1' })), NOW).ok).toBe(false);
  });
});

describe('the licence gate', () => {
  it('is Enterprise with a valid licence, in production too', () => {
    const decision = gate({
      NODE_ENV: 'production',
      RISKBOUND_LICENSE: token(payload()),
    });
    expect(decision).toEqual({
      enterprise: true,
      reason: 'licensed to Acme Bank until 2027-12-01T00:00:00.000Z',
    });
  });

  it('is Community with an invalid licence, even with RISKBOUND_EE=1', () => {
    const decision = gate({
      NODE_ENV: 'development',
      RISKBOUND_EE: '1',
      RISKBOUND_LICENSE: token(payload(), other.privateKey),
    });
    expect(decision.enterprise).toBe(false);
    expect(decision.reason).toMatch(/^RISKBOUND_LICENSE: /);
  });

  it('is Community without a licence', () => {
    expect(gate({ NODE_ENV: 'production' }).enterprise).toBe(false);
    expect(gate({}).enterprise).toBe(false);
  });

  it('ignores RISKBOUND_EE=1 in production', () => {
    const decision = gate({ NODE_ENV: 'production', RISKBOUND_EE: '1' });
    expect(decision.enterprise).toBe(false);
    expect(decision.reason).toMatch(/development switch/);
  });

  it('accepts RISKBOUND_EE=1 outside production, for local work on ee/', () => {
    expect(gate({ NODE_ENV: 'development', RISKBOUND_EE: '1' }).enterprise).toBe(true);
    expect(gate({ RISKBOUND_EE: '1' }).enterprise).toBe(true);
    expect(gate({ NODE_ENV: 'development', RISKBOUND_EE: 'true' }).enterprise).toBe(
      false,
    );
  });
});
