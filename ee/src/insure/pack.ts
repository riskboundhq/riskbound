import { createPublicKey } from 'node:crypto';
import { documentDigest } from '../../../src/modules/evidence/sign-document';
import type {
  EventSigner,
  SignatureAlgorithm,
} from '../../../src/modules/evidence/signer';
import { verifySignature } from '../../../src/modules/evidence/verify';

// The insurer pack: one JSON document with a tenant's exposure, controls,
// record, the indicative price with its factors, and how the evidence
// verifies. Signed by the server's evidence signer, so an insurer can check
// it was not changed after it left us. See docs/adr/0014.

export const PACK_FORMAT = 'riskbound-insurer-pack';
// A change to the shape of the pack is a new version.
// 2 added the losses the organisation recorded (ADR 0043).
export const PACK_VERSION = '2';

export const DISCLAIMER =
  'Indicative only. This is not a quote, not an offer of insurance and not insurance or financial advice. Riskbound does not carry risk or sell insurance. Cover is placed by licensed partner insurers, who set their own terms and price.';

const SIGNED_MESSAGE =
  'the 32 bytes of the SHA-256 of the canonical JSON of `pack` (keys sorted at every level), hex-decoded';

export interface PackSignature {
  algorithm: SignatureAlgorithm;
  key_id: string;
  public_key_pem: string;
  signed_message: string;
  digest_sha256: string;
  // Base64.
  value: string;
}

export interface SignedPack<T> {
  pack: T;
  // Null when the server has no signer (development only). Production
  // refuses to start without one.
  signature: PackSignature | null;
}

export function packDigest(pack: unknown): string {
  return documentDigest(pack).toString('hex');
}

export async function signPack<T>(
  pack: T,
  signer: EventSigner | null,
): Promise<SignedPack<T>> {
  if (!signer) return { pack, signature: null };
  const digest = packDigest(pack);
  const signed = await signer.sign(Buffer.from(digest, 'hex'));
  const key = await signer.publicKey();
  return {
    pack,
    signature: {
      algorithm: signed.algorithm,
      key_id: signed.keyId,
      public_key_pem: key.publicKeyPem,
      signed_message: SIGNED_MESSAGE,
      digest_sha256: digest,
      value: signed.signature,
    },
  };
}

export type PackProblem = 'unsigned' | 'digest_mismatch' | 'bad_signature' | 'bad_key';

export interface PackCheck {
  ok: boolean;
  problem: PackProblem | null;
  digest: string;
}

// Checks a pack. Pass the public key you got some other way (for example
// from GET /v1/events/keys, or from KMS): the key inside the pack only
// proves the pack matches itself.
export function verifyPack(
  signed: SignedPack<unknown>,
  publicKeyPem?: string,
): PackCheck {
  const digest = packDigest(signed.pack);
  const sig = signed.signature;
  if (!sig) return { ok: false, problem: 'unsigned', digest };
  if (sig.digest_sha256 !== digest)
    return { ok: false, problem: 'digest_mismatch', digest };
  let key;
  try {
    key = createPublicKey(publicKeyPem ?? sig.public_key_pem);
  } catch {
    return { ok: false, problem: 'bad_key', digest };
  }
  return verifySignature(sig.algorithm, key, digest, sig.value)
    ? { ok: true, problem: null, digest }
    : { ok: false, problem: 'bad_signature', digest };
}
