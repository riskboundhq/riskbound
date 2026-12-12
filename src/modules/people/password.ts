import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// How a person's password is kept (docs/adr/0046): a salted scrypt hash,
// with its cost written in front so the cost can be raised later without
// losing the passwords already set. The password itself is never stored
// and never written to an event or a log.

// The shortest password taken. Length is the only rule: a long phrase is
// harder to guess than a short string with a symbol in it.
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 200;

const LOG_N = 15; // 32,768 rounds
const R = 8;
const P = 1;
const KEY_BYTES = 32;

function derive(password: string, salt: Buffer, logN: number, r: number, p: number) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      KEY_BYTES,
      // scrypt needs 128 * N * r bytes, which is over Node's default cap.
      { N: 2 ** logN, r, p, maxmem: 256 * 2 ** logN * r },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, LOG_N, R, P);
  return [
    'scrypt',
    LOG_N,
    R,
    P,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

// False for a wrong password and for a stored value this code cannot read.
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, logN, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const cost = [Number(logN), Number(r), Number(p)];
  // Costs outside what this server would ever write are refused, so a
  // damaged row cannot make a check run for minutes.
  if (!cost.every(Number.isInteger) || cost[0]! < 10 || cost[0]! > 20) return false;
  if (cost[1]! < 1 || cost[1]! > 16 || cost[2]! < 1 || cost[2]! > 4) return false;
  try {
    const want = Buffer.from(key, 'base64url');
    const got = await derive(
      password,
      Buffer.from(salt, 'base64url'),
      cost[0]!,
      cost[1]!,
      cost[2]!,
    );
    return want.length === got.length && timingSafeEqual(want, got);
  } catch {
    return false;
  }
}

// A hash of nothing anyone knows, checked when an address has no password,
// so that an unknown address takes as long to refuse as a known one.
let decoy: Promise<string> | null = null;
export async function spendTime(password: string): Promise<void> {
  decoy ??= hashPassword(randomBytes(24).toString('base64url'));
  await verifyPassword(password, await decoy);
}
