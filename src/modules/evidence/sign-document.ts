import { createHash } from 'node:crypto';
import { canonicalJson } from '../../common/hash';
import type { EventSigner, SignatureAlgorithm } from './signer';

// Signs a whole document with the key that signs the evidence record: an
// attack test report, a certificate, an incident file, a standards pack.
// One way to do it, so every signed document is checked the same way.

// A type, not an interface, so it can be stored in a jsonb column as is.
export type DocumentSignature = {
  // Says in words what the signature is over, for whoever checks it.
  signedMessage: string;
  digestSha256: string;
  algorithm: SignatureAlgorithm;
  keyId: string;
  // Base64.
  signature: string;
  publicKeyPem: string;
};

// The 32 bytes that get signed: the SHA-256 of the document's canonical
// JSON, with keys sorted at every level.
export function documentDigest(document: unknown): Buffer {
  return createHash('sha256').update(canonicalJson(document), 'utf8').digest();
}

export async function signDocument(
  signer: EventSigner,
  document: unknown,
  signedMessage: string,
): Promise<DocumentSignature> {
  const digest = documentDigest(document);
  const [signed, key] = await Promise.all([signer.sign(digest), signer.publicKey()]);
  return {
    signedMessage,
    digestSha256: digest.toString('hex'),
    algorithm: signed.algorithm,
    keyId: signed.keyId,
    signature: signed.signature,
    publicKeyPem: key.publicKeyPem,
  };
}
