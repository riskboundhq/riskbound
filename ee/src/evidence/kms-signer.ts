import { createPublicKey } from 'node:crypto';
import {
  GetPublicKeyCommand,
  SignCommand,
  type GetPublicKeyCommandOutput,
  type SignCommandOutput,
  type SigningAlgorithmSpec,
} from '@aws-sdk/client-kms';
import type {
  EventSignature,
  EventSigner,
  SignatureAlgorithm,
  SigningPublicKey,
} from '../../../src/modules/evidence/signer';

// The part of KMSClient this signer uses, so tests can pass a fake.
export interface KmsClientLike {
  send(
    command: GetPublicKeyCommand | SignCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<unknown>;
}

// Key specs this signer accepts, and how each one signs. Both sign the raw
// message (MessageType RAW): KMS requires RAW for ED25519_SHA_512, and for
// ECDSA_SHA_256 it hashes the message with SHA-256 first, which is what any
// standard ECDSA verifier expects.
const SPECS: Record<string, { kms: SigningAlgorithmSpec; ours: SignatureAlgorithm }> = {
  ECC_NIST_EDWARDS25519: { kms: 'ED25519_SHA_512', ours: 'ed25519' },
  ECC_NIST_P256: { kms: 'ECDSA_SHA_256', ours: 'ecdsa-p256-sha256' },
};

interface KeyInfo extends SigningPublicKey {
  kmsAlgorithm: SigningAlgorithmSpec;
}

// Signs with an asymmetric AWS KMS key. The private key never leaves KMS.
// The key must have KeyUsage SIGN_VERIFY and a key spec listed above.
export class KmsSigner implements EventSigner {
  private info: Promise<KeyInfo> | null = null;

  constructor(
    private readonly client: KmsClientLike,
    private readonly keyId: string,
    // A slow KMS call holds the tenant's event lock, so it is cut short.
    private readonly timeoutMs = 2000,
  ) {}

  async publicKey(): Promise<SigningPublicKey> {
    const { keyId, algorithm, publicKeyPem } = await this.load();
    return { keyId, algorithm, publicKeyPem };
  }

  async sign(digest: Uint8Array): Promise<EventSignature> {
    const info = await this.load();
    const out = (await this.client.send(
      new SignCommand({
        KeyId: info.keyId,
        Message: digest,
        MessageType: 'RAW',
        SigningAlgorithm: info.kmsAlgorithm,
      }),
      { abortSignal: AbortSignal.timeout(this.timeoutMs) },
    )) as SignCommandOutput;
    if (!out.Signature || out.Signature.length === 0) {
      throw new Error('KMS returned no signature');
    }
    if (out.SigningAlgorithm && out.SigningAlgorithm !== info.kmsAlgorithm) {
      throw new Error(
        `KMS signed with ${out.SigningAlgorithm}, not ${info.kmsAlgorithm}`,
      );
    }
    return {
      signature: Buffer.from(out.Signature).toString('base64'),
      keyId: info.keyId,
      algorithm: info.algorithm,
    };
  }

  // Reads the public key once and checks the key can sign the way we need.
  // A failed read is not cached, so the next call tries again.
  private load(): Promise<KeyInfo> {
    if (!this.info) {
      this.info = this.fetchKey().catch((err: unknown) => {
        this.info = null;
        throw err;
      });
    }
    return this.info;
  }

  private async fetchKey(): Promise<KeyInfo> {
    const out = (await this.client.send(new GetPublicKeyCommand({ KeyId: this.keyId }), {
      abortSignal: AbortSignal.timeout(this.timeoutMs),
    })) as GetPublicKeyCommandOutput;

    if (out.KeyUsage !== 'SIGN_VERIFY') {
      throw new Error(
        `KMS key ${this.keyId} has KeyUsage ${out.KeyUsage}, not SIGN_VERIFY`,
      );
    }
    const spec = out.KeySpec ? SPECS[out.KeySpec] : undefined;
    if (!spec) {
      throw new Error(
        `KMS key ${this.keyId} has key spec ${out.KeySpec}. Use ECC_NIST_EDWARDS25519 or ECC_NIST_P256`,
      );
    }
    if (out.SigningAlgorithms && !out.SigningAlgorithms.includes(spec.kms)) {
      throw new Error(`KMS key ${this.keyId} does not support ${spec.kms}`);
    }
    if (!out.PublicKey) throw new Error(`KMS returned no public key for ${this.keyId}`);

    const publicKeyPem = createPublicKey({
      key: Buffer.from(out.PublicKey),
      format: 'der',
      type: 'spki',
    })
      .export({ type: 'spki', format: 'pem' })
      .toString();

    return {
      // The key ARN, so the id stays the same whether config used an alias,
      // a key id or an ARN.
      keyId: out.KeyId ?? this.keyId,
      algorithm: spec.ours,
      kmsAlgorithm: spec.kms,
      publicKeyPem,
    };
  }
}
