import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

// A local OpenID Connect provider for tests and local runs. It speaks the
// standard parts Riskbound uses: discovery, an authorize endpoint, the
// authorization code flow with PKCE (S256), client_secret_basic or a public
// client, and RS256 ID tokens with a JWKS. Nothing here signs up for or
// calls an outside service. Never run it in production.
//
// Local use:
//   npx ts-node ee/scripts/mock-oidc-provider.ts --port 4455
// prints the issuer, client id and secret. The authorize page lists the
// users to sign in as.

export interface MockUser {
  sub: string;
  email: string;
  name: string;
  emailVerified?: boolean;
  // Sent as the `groups` claim, the way many providers send groups. Leave
  // it out for a user with no such claim. `groupsClaim` sends one string
  // in place of a list, as some providers do for a single group.
  groups?: string[] | string;
}

export interface MockOidcOptions {
  port?: number;
  clientId: string;
  // Null for a public client.
  clientSecret: string | null;
  users: MockUser[];
}

interface PendingCode {
  user: MockUser;
  clientId: string;
  redirectUri: string;
  nonce: string;
  challenge: string;
}

export class MockOidcProvider {
  issuer = '';
  readonly codes = new Map<string, PendingCode>();
  // Tests change what the next ID token says, or what signs it.
  tamper: ((claims: Record<string, unknown>) => Record<string, unknown>) | null = null;
  signWith: KeyObject | null = null;
  private readonly server: Server;
  private readonly key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  private readonly kid = randomBytes(8).toString('hex');

  constructor(private readonly options: MockOidcOptions) {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        send(res, 500, { error: 'server_error', error_description: String(err) });
      });
    });
    // Longer than a test file runs, so a client never reuses a connection
    // this server has just closed for being idle.
    this.server.keepAliveTimeout = 120_000;
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) =>
      this.server.listen(this.options.port ?? 0, '127.0.0.1', resolve),
    );
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.server.close(resolve));
  }

  // What the authorize endpoint does when a person picks a user: a code for
  // the client, sent back to its redirect_uri. Tests call it directly.
  approve(authorizeUrl: string, sub: string): URL {
    const url = new URL(authorizeUrl);
    const q = url.searchParams;
    const user = this.options.users.find((u) => u.sub === sub);
    if (!user) throw new Error(`No mock user ${sub}`);
    if (q.get('response_type') !== 'code') throw new Error('response_type must be code');
    if (q.get('client_id') !== this.options.clientId) throw new Error('unknown client');
    if (q.get('code_challenge_method') !== 'S256')
      throw new Error('PKCE S256 is required');
    if (!q.get('scope')?.split(' ').includes('openid'))
      throw new Error('scope needs openid');
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, {
      user,
      clientId: q.get('client_id')!,
      redirectUri: q.get('redirect_uri')!,
      nonce: q.get('nonce') ?? '',
      challenge: q.get('code_challenge') ?? '',
    });
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state') ?? '');
    return back;
  }

  idToken(claims: Record<string, unknown>): string {
    const header = { alg: 'RS256', typ: 'JWT', kid: this.kid };
    const body = this.tamper ? this.tamper(claims) : claims;
    const input = `${b64(header)}.${b64(body)}`;
    const signature = sign(
      'sha256',
      Buffer.from(input),
      this.signWith ?? this.key.privateKey,
    );
    return `${input}.${signature.toString('base64url')}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.issuer);
    if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
      return send(res, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'none'],
      });
    }
    if (req.method === 'GET' && url.pathname === '/jwks') {
      const jwk = this.key.publicKey.export({ format: 'jwk' });
      return send(res, 200, {
        keys: [{ ...jwk, kid: this.kid, use: 'sig', alg: 'RS256' }],
      });
    }
    if (req.method === 'GET' && url.pathname === '/authorize') {
      // A page to pick who to sign in as. Picking one approves.
      const sub = url.searchParams.get('login_as');
      if (sub) {
        try {
          const back = this.approve(url.toString(), sub);
          res.writeHead(302, { location: back.toString() }).end();
        } catch (err) {
          send(res, 400, { error: 'invalid_request', error_description: String(err) });
        }
        return;
      }
      const links = this.options.users
        .map((u) => {
          const pick = new URL(url);
          pick.searchParams.set('login_as', u.sub);
          return `<li><a href="${escapeHtml(pick.toString())}">${escapeHtml(u.name)} (${escapeHtml(u.email)})</a></li>`;
        })
        .join('');
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          `<!doctype html><title>Mock identity provider</title><h1>Mock identity provider</h1><p>Sign in as:</p><ul>${links}</ul>`,
        );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      return this.token(req, res);
    }
    send(res, 404, { error: 'not_found' });
  }

  private async token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req));
    let clientId = form.get('client_id');
    let secret: string | null = null;
    const auth = req.headers.authorization;
    if (auth?.startsWith('Basic ')) {
      const [id, pass] = Buffer.from(auth.slice(6), 'base64').toString('utf8').split(':');
      clientId = decodeURIComponent(id ?? '');
      secret = decodeURIComponent(pass ?? '');
    }
    const refuse = (error: string) => send(res, 400, { error });
    if (clientId !== this.options.clientId) return refuse('invalid_client');
    if (this.options.clientSecret !== null && secret !== this.options.clientSecret) {
      return send(res, 401, { error: 'invalid_client' });
    }
    if (form.get('grant_type') !== 'authorization_code')
      return refuse('unsupported_grant_type');
    const code = this.codes.get(form.get('code') ?? '');
    // A code works once.
    this.codes.delete(form.get('code') ?? '');
    if (!code || code.clientId !== clientId) return refuse('invalid_grant');
    if (code.redirectUri !== form.get('redirect_uri')) return refuse('invalid_grant');
    const verifier = form.get('code_verifier') ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (challenge !== code.challenge) return refuse('invalid_grant');

    const now = Math.floor(Date.now() / 1000);
    const idToken = this.idToken({
      iss: this.issuer,
      sub: code.user.sub,
      aud: clientId,
      exp: now + 300,
      iat: now,
      nonce: code.nonce,
      email: code.user.email,
      email_verified: code.user.emailVerified ?? true,
      name: code.user.name,
      ...(code.user.groups === undefined ? {} : { groups: code.user.groups }),
    });
    send(res, 200, {
      access_token: randomBytes(24).toString('base64url'),
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken,
    });
  }
}

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res
    .writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    })
    .end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

async function main() {
  const portArg = process.argv.indexOf('--port');
  const port = portArg > 0 ? Number(process.argv[portArg + 1]) : 4455;
  const provider = await new MockOidcProvider({
    port,
    clientId: 'riskbound-dashboard',
    clientSecret: 'mock-client-secret',
    users: [
      { sub: 'u-dana', email: 'dana@example.com', name: 'Dana Reviewer' },
      { sub: 'u-sam', email: 'sam@example.com', name: 'Sam Operator' },
    ],
  }).start();
  console.warn(`Mock OIDC provider at ${provider.issuer}`);
  console.warn('client_id riskbound-dashboard, client secret mock-client-secret');
  console.warn('Users: dana@example.com, sam@example.com');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
