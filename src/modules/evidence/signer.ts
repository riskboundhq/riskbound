import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  type KeyObject,
} from 'node:crypto';
import type { SignatureAlgorithm } from '../../db/schema';

// The signer port. See docs/adr/0007.
//
// What gets signed is the 32 raw bytes of an event's hash. That hash already
// covers the event and the hash before it, so one signature binds the event
// to its place in the chain.

export const EVENT_SIGNER = Symbol('EVENT_SIGNER');

export type { SignatureAlgorithm };

export interface EventSignature {
  // Base64.
  signature: string;
  keyId: string;
  algorithm: SignatureAlgorithm;
}

export interface SigningPublicKey {
  keyId: string;
  algorithm: SignatureAlgorithm;
  publicKeyPem: string;
}

export interface EventSigner {
  sign(digest: Uint8Array): Promise<EventSignature>;
  publicKey(): Promise<SigningPublicKey>;
}

// A short, stable id for a key that has no name of its own: the first 16
// hex characters of the SHA-256 of its DER public key.
function fingerprint(publicKey: KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}

// Reads a private key given as PEM, or as base64 of the PKCS#8 DER bytes,
// which fits on one line in an environment variable.
function readPrivateKey(value: string): KeyObject {
  const text = value.trim();
  if (text.startsWith('-----BEGIN')) return createPrivateKey(text.replace(/\\n/g, '\n'));
  return createPrivateKey({
    key: Buffer.from(text, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
}

// Signs with an Ed25519 key held in process memory. For development and
// tests. Production uses KMS, where the private key never leaves AWS.
export class LocalEd25519Signer implements EventSigner {
  private readonly key: KeyObject;
  private readonly info: SigningPublicKey;

  constructor(privateKey: string | KeyObject) {
    this.key = typeof privateKey === 'string' ? readPrivateKey(privateKey) : privateKey;
    if (this.key.asymmetricKeyType !== 'ed25519') {
      throw new Error(
        `The local signer needs an Ed25519 key, got ${this.key.asymmetricKeyType ?? 'unknown'}`,
      );
    }
    const pub = createPublicKey(this.key);
    this.info = {
      keyId: `local:${fingerprint(pub)}`,
      algorithm: 'ed25519',
      publicKeyPem: pub.export({ type: 'spki', format: 'pem' }).toString(),
    };
  }

  async sign(digest: Uint8Array): Promise<EventSignature> {
    return {
      signature: sign(null, digest, this.key).toString('base64'),
      keyId: this.info.keyId,
      algorithm: this.info.algorithm,
    };
  }

  async publicKey(): Promise<SigningPublicKey> {
    return this.info;
  }
}
