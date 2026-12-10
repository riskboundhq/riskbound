import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

// A device that holds one passkey, for tests. It makes a real key pair and
// builds and signs the answers a real device would give, so the checks in
// the API run for real.

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

// A very small CBOR writer: only what a passkey's answer needs.
function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return Buffer.concat([head(3, b.length), b]);
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v]);
  return Buffer.concat([
    head(5, v.size),
    ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)]),
  ]);
}

const sha256 = (v: Uint8Array | string) => createHash('sha256').update(v).digest();
const b64 = (v: Uint8Array) => Buffer.from(v).toString('base64url');
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

export interface Twist {
  // The device did not check the person.
  noUserCheck?: boolean;
  // The answer was made on another site.
  origin?: string;
  // The signature was changed on the way.
  badSignature?: boolean;
  // The device was made for another site.
  rpId?: string;
}

export function passkeyDevice(rpId: string, origin: string) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const privateKey: KeyObject = pair.privateKey;
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const coseKey = cbor(
    new Map<number, Cbor>([
      [1, 2], // an elliptic-curve key
      [3, -7], // signing with ES256
      [-1, 1], // on the P-256 curve
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ]),
  );
  const credentialId = randomBytes(20);
  const id = b64(credentialId);
  let counter = 0;

  const clientData = (type: string, challenge: string, from: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: from, crossOrigin: false }));
  const flags = (twist: Twist, attested: boolean) =>
    0x01 | (twist.noUserCheck ? 0 : 0x04) | (attested ? 0x40 : 0);

  return {
    id,
    // What the device hands back when asked to make a passkey.
    create(options: { challenge: string }, twist: Twist = {}) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(credentialId.length);
      const authData = Buffer.concat([
        sha256(twist.rpId ?? rpId),
        Buffer.from([flags(twist, true)]),
        u32(counter),
        Buffer.alloc(16),
        length,
        credentialId,
        coseKey,
      ]);
      const attestationObject = cbor(
        new Map<string, Cbor>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      );
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: b64(
            clientData('webauthn.create', options.challenge, twist.origin ?? origin),
          ),
          attestationObject: b64(attestationObject),
          transports: ['internal'],
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
    // What the device hands back when asked to sign in.
    get(options: { challenge: string }, twist: Twist = {}) {
      counter += 1;
      const authData = Buffer.concat([
        sha256(twist.rpId ?? rpId),
        Buffer.from([flags(twist, false)]),
        u32(counter),
      ]);
      const data = clientData('webauthn.get', options.challenge, twist.origin ?? origin);
      const signature = createSign('SHA256')
        .update(Buffer.concat([authData, sha256(data)]))
        .sign(privateKey);
      if (twist.badSignature) signature[signature.length - 1]! ^= 0xff;
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: b64(data),
          authenticatorData: b64(authData),
          signature: b64(signature),
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
  };
}
