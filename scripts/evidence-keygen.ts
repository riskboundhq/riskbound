import { generateKeyPairSync } from 'node:crypto';

// Makes an Ed25519 key pair for the local evidence signer, for development
// and for the server (docs/adr/0008). Run it on your own machine and put the
// private key straight into the GitHub environment secret.
//
//   node scripts/evidence-keygen.ts
//
// Put the two EVIDENCE_ lines in .env. Keep the public key: it is what
// scripts/verify-evidence.ts checks an export against.

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const der = privateKey.export({ type: 'pkcs8', format: 'der' });

console.log('# Add to .env, or to the EVIDENCE_SIGNING_KEY environment secret:');
console.log('EVIDENCE_SIGNER=local');
console.log(`EVIDENCE_SIGNING_KEY=${der.toString('base64')}`);
console.log('');
console.log('# Public key, for scripts/verify-evidence.ts --public-key:');
console.log(publicKey.export({ type: 'spki', format: 'pem' }).toString().trim());
