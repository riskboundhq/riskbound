import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { GetPublicKeyCommand, type SignCommand } from '@aws-sdk/client-kms';
import { EvidenceUnavailableError } from '../../src/common/errors';
import { KmsSigner, type KmsClientLike } from '../src/evidence/kms-signer';
import { checkBoth, rowsOf, setup } from '../../test/helpers';

// The KMS signer (docs/adr/0007), an Enterprise feature (docs/adr/0018).

// A stand-in for KMS that holds a real key, so its signatures really verify.
class FakeKms implements KmsClientLike {
  readonly calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  failSign = false;
  failGetPublicKey = false;
  keyUsage = 'SIGN_VERIFY';
  readonly arn =
    'arn:aws:kms:eu-west-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab';

  constructor(
    private readonly keySpec: 'ECC_NIST_EDWARDS25519' | 'ECC_NIST_P256' | 'RSA_2048',
    private readonly privateKey: KeyObject,
  ) {}

  async send(command: GetPublicKeyCommand | SignCommand): Promise<unknown> {
    const input = command.input as unknown as Record<string, unknown>;
    if (command instanceof GetPublicKeyCommand) {
      this.calls.push({ name: 'GetPublicKey', input });
      if (this.failGetPublicKey) throw new Error('AccessDeniedException');
      return {
        KeyId: this.arn,
        KeySpec: this.keySpec,
        KeyUsage: this.keyUsage,
        SigningAlgorithms:
          this.keySpec === 'ECC_NIST_EDWARDS25519'
            ? ['ED25519_SHA_512', 'ED25519_PH_SHA_512']
            : ['ECDSA_SHA_256'],
        PublicKey: new Uint8Array(
          createPublicKey(this.privateKey).export({ type: 'spki', format: 'der' }),
        ),
      };
    }
    this.calls.push({ name: 'Sign', input });
    if (this.failSign) throw new Error('KMSInternalException');
    const message = input.Message as Uint8Array;
    const ed = this.keySpec === 'ECC_NIST_EDWARDS25519';
    return {
      KeyId: this.arn,
      SigningAlgorithm: input.SigningAlgorithm,
      Signature: new Uint8Array(sign(ed ? null : 'sha256', message, this.privateKey)),
    };
  }
}

describe('KMS signer, against a fake client', () => {
  it('signs Ed25519 keys with ED25519_SHA_512 over the raw hash bytes', async () => {
    const kms = new FakeKms(
      'ECC_NIST_EDWARDS25519',
      generateKeyPairSync('ed25519').privateKey,
    );
    const signer = new KmsSigner(kms, 'alias/riskbound-evidence');
    const t = await setup({ signer });
    await t.refund(4_000);

    const signCalls = kms.calls.filter((c) => c.name === 'Sign');
    expect(signCalls).toHaveLength(2);
    const [row] = await rowsOf(t);
    expect(signCalls[0]!.input).toMatchObject({
      KeyId: kms.arn,
      MessageType: 'RAW',
      SigningAlgorithm: 'ED25519_SHA_512',
    });
    expect(Buffer.from(signCalls[0]!.input.Message as Uint8Array).toString('hex')).toBe(
      row!.hash,
    );
    // The public key is read once, by alias, and then remembered.
    expect(kms.calls.filter((c) => c.name === 'GetPublicKey')).toEqual([
      { name: 'GetPublicKey', input: { KeyId: 'alias/riskbound-evidence' } },
    ]);
    expect(row).toMatchObject({ signingKeyId: kms.arn, signatureAlg: 'ed25519' });

    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({ ok: true, fullySigned: true });
    expect(standalone).toMatchObject({ ok: true, signed: 2 });
  });

  it('signs P-256 keys with ECDSA_SHA_256, and both checkers accept it', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const kms = new FakeKms('ECC_NIST_P256', privateKey);
    const t = await setup({ signer: new KmsSigner(kms, kms.arn) });
    await t.refund(4_000);

    expect(kms.calls.find((c) => c.name === 'Sign')!.input).toMatchObject({
      MessageType: 'RAW',
      SigningAlgorithm: 'ECDSA_SHA_256',
    });
    const [row] = await rowsOf(t);
    expect(row!.signatureAlg).toBe('ecdsa-p256-sha256');
    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({ ok: true, fullySigned: true });
    expect(standalone).toMatchObject({ ok: true, signed: 2 });
  });

  it('refuses a key that cannot sign the way we need', async () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    await expect(
      new KmsSigner(new FakeKms('RSA_2048', rsa), 'k').publicKey(),
    ).rejects.toThrow(/key spec RSA_2048/);

    const kms = new FakeKms(
      'ECC_NIST_EDWARDS25519',
      generateKeyPairSync('ed25519').privateKey,
    );
    kms.keyUsage = 'ENCRYPT_DECRYPT';
    await expect(new KmsSigner(kms, 'k').publicKey()).rejects.toThrow(/SIGN_VERIFY/);
  });

  it('fails closed when KMS is down, and recovers when it is back', async () => {
    const kms = new FakeKms(
      'ECC_NIST_EDWARDS25519',
      generateKeyPairSync('ed25519').privateKey,
    );
    const signer = new KmsSigner(kms, kms.arn);
    kms.failGetPublicKey = true;
    await expect(signer.publicKey()).rejects.toThrow(/AccessDenied/);
    kms.failGetPublicKey = false;

    const t = await setup({ signer });
    kms.failSign = true;
    await expect(t.refund(4_000)).rejects.toBeInstanceOf(EvidenceUnavailableError);
    kms.failSign = false;
    await t.refund(4_000);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({ ok: true, checked: 2 });
  });
});
