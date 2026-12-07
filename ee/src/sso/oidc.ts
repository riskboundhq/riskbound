import {
  createPublicKey,
  verify as verifySignature,
  type JsonWebKeyInput,
} from 'node:crypto';
import { UnauthenticatedError, UpstreamError } from '../../../src/common/errors';

// A small OpenID Connect relying party: discovery, the authorization code
// flow with PKCE, and ID token checks. Standards only, no vendor code, so
// any OIDC provider works (Okta, Entra ID, Google, Auth0, Keycloak). See
// docs/adr/0016.
//
// Every check fails closed: anything missing, unexpected or unreachable
// ends in an error and no session.

export interface OidcProviderConfig {
  issuer: string;
  clientId: string;
  // Null for a public client: PKCE alone proves the caller.
  clientSecret: string | null;
}

export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  // Every claim of the ID token, after its signature and its checks. The
  // caller reads the role claim from here.
  claims: Record<string, unknown>;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

type Fetch = typeof fetch;

// RS256 is the one every provider must offer. ES256 is common too.
const ALGORITHMS = new Set(['RS256', 'ES256']);
type JsonWebKey = JsonWebKeyInput['key'] & { kid?: string; use?: string };

const CACHE_MS = 10 * 60 * 1000;
const SKEW_SECONDS = 60;
const TIMEOUT_MS = 8000;

export class OidcClient {
  private readonly discoveries = new Map<string, { at: number; doc: Discovery }>();
  private readonly keySets = new Map<string, { at: number; keys: JsonWebKey[] }>();

  constructor(
    private readonly options: {
      // Production allows only https issuers.
      requireHttps: boolean;
      now?: () => Date;
      fetch?: Fetch;
    },
  ) {}

  private get fetch(): Fetch {
    return this.options.fetch ?? fetch;
  }

  private nowSeconds(): number {
    return Math.floor((this.options.now?.() ?? new Date()).getTime() / 1000);
  }

  // Where to send the person's browser to sign in.
  async authorizationUrl(
    provider: OidcProviderConfig,
    request: { redirectUri: string; state: string; nonce: string; codeChallenge: string },
  ): Promise<string> {
    const doc = await this.discover(provider.issuer);
    const url = new URL(doc.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', provider.clientId);
    url.searchParams.set('redirect_uri', request.redirectUri);
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', request.state);
    url.searchParams.set('nonce', request.nonce);
    url.searchParams.set('code_challenge', request.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  // Trades the code for tokens and returns who signed in, once the ID token
  // has passed every check.
  async signIn(
    provider: OidcProviderConfig,
    request: { code: string; codeVerifier: string; redirectUri: string; nonce: string },
  ): Promise<OidcIdentity> {
    const doc = await this.discover(provider.issuer);
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: request.code,
      redirect_uri: request.redirectUri,
      code_verifier: request.codeVerifier,
    });
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    if (provider.clientSecret) {
      // client_secret_basic, with both parts form-encoded first (RFC 6749 2.3.1).
      const user = encodeURIComponent(provider.clientId);
      const pass = encodeURIComponent(provider.clientSecret);
      headers.authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    } else {
      body.set('client_id', provider.clientId);
    }

    const tokens = await this.getJson(doc.token_endpoint, {
      method: 'POST',
      headers,
      body,
    });
    const idToken = (tokens as { id_token?: unknown }).id_token;
    if (typeof idToken !== 'string') {
      throw new UnauthenticatedError('The identity provider sent no ID token');
    }
    return this.verifyIdToken(provider, idToken, request.nonce);
  }

  async verifyIdToken(
    provider: OidcProviderConfig,
    token: string,
    nonce: string,
  ): Promise<OidcIdentity> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthenticatedError('The ID token is malformed');
    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
    const header = decodeJson(headerPart) as { alg?: unknown; kid?: unknown };
    const claims = decodeJson(payloadPart) as Record<string, unknown>;

    const alg = typeof header.alg === 'string' ? header.alg : '';
    if (!ALGORITHMS.has(alg)) {
      throw new UnauthenticatedError(
        `The ID token algorithm ${alg || 'none'} is not accepted`,
      );
    }
    const doc = await this.discover(provider.issuer);
    const jwk = await this.findKey(doc.jwks_uri, alg, header.kid);
    const signed = Buffer.from(`${headerPart}.${payloadPart}`);
    const signature = Buffer.from(signaturePart, 'base64url');
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    const ok =
      alg === 'RS256'
        ? key.asymmetricKeyType === 'rsa' &&
          verifySignature('sha256', signed, key, signature)
        : key.asymmetricKeyType === 'ec' &&
          verifySignature(
            'sha256',
            signed,
            { key, dsaEncoding: 'ieee-p1363' },
            signature,
          );
    if (!ok) throw new UnauthenticatedError('The ID token signature does not match');

    const now = this.nowSeconds();
    const fail = (why: string): never => {
      throw new UnauthenticatedError(`The ID token was refused: ${why}`);
    };
    if (claims.iss !== provider.issuer) fail('it is from another issuer');
    const aud = claims.aud;
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(provider.clientId)) fail('it is for another client');
    if (audiences.length > 1 && claims.azp !== provider.clientId) {
      fail('it was issued to another party');
    }
    if (typeof claims.exp !== 'number' || claims.exp + SKEW_SECONDS < now) {
      fail('it has expired');
    }
    if (typeof claims.iat !== 'number' || claims.iat - SKEW_SECONDS > now) {
      fail('it is dated in the future');
    }
    if (claims.nonce !== nonce) fail('the nonce does not match this sign-in');
    if (typeof claims.sub !== 'string' || !claims.sub) fail('it names no subject');

    return {
      issuer: provider.issuer,
      subject: claims.sub as string,
      email: typeof claims.email === 'string' ? claims.email : null,
      emailVerified: claims.email_verified === true || claims.email_verified === 'true',
      name: typeof claims.name === 'string' ? claims.name : null,
      claims,
    };
  }

  private async discover(issuer: string): Promise<Discovery> {
    const cached = this.discoveries.get(issuer);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.doc;

    this.checkUrl(issuer, 'issuer');
    const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
    const doc = (await this.getJson(url)) as Partial<Discovery>;
    // The document must name the issuer we asked for (OIDC Discovery 4.3).
    if (doc.issuer !== issuer) {
      throw new UpstreamError('The identity provider names a different issuer');
    }
    for (const field of [
      'authorization_endpoint',
      'token_endpoint',
      'jwks_uri',
    ] as const) {
      if (typeof doc[field] !== 'string') {
        throw new UpstreamError(`The identity provider has no ${field}`);
      }
      this.checkUrl(doc[field], field);
    }
    const full = doc as Discovery;
    this.discoveries.set(issuer, { at: Date.now(), doc: full });
    return full;
  }

  // The key that signed a token. An unknown key id refetches once, for a
  // provider that has just rotated its keys.
  private async findKey(jwksUri: string, alg: string, kid: unknown): Promise<JsonWebKey> {
    const kty = alg === 'RS256' ? 'RSA' : 'EC';
    const pick = (keys: JsonWebKey[]) =>
      keys.filter(
        (k) =>
          k.kty === kty &&
          (kty !== 'EC' || k.crv === 'P-256') &&
          (k.use === undefined || k.use === 'sig') &&
          (kid === undefined || k.kid === kid),
      );
    let cached = this.keySets.get(jwksUri);
    let found = cached && Date.now() - cached.at < CACHE_MS ? pick(cached.keys) : [];
    if (found.length === 0) {
      const set = (await this.getJson(jwksUri)) as { keys?: unknown };
      const keys = Array.isArray(set.keys) ? (set.keys as JsonWebKey[]) : [];
      cached = { at: Date.now(), keys };
      this.keySets.set(jwksUri, cached);
      found = pick(keys);
    }
    // Without a key id, the choice must not be a guess.
    if (found.length !== 1) {
      throw new UnauthenticatedError('The key that signed the ID token is not known');
    }
    return found[0]!;
  }

  private checkUrl(value: string, what: string): void {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new UpstreamError(`The ${what} is not a URL`);
    }
    if (this.options.requireHttps && url.protocol !== 'https:') {
      throw new UpstreamError(`The ${what} must use https`);
    }
  }

  private async getJson(url: string, init: RequestInit = {}): Promise<unknown> {
    const send = () =>
      this.fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    let res: Response;
    try {
      res = await send();
    } catch {
      // A GET (discovery, keys) is safe to repeat once, for a pooled
      // connection the provider closed while it sat idle. The token request
      // is not repeated: its code works once.
      try {
        if ((init.method ?? 'GET') !== 'GET') throw new Error('not repeated');
        res = await send();
      } catch {
        throw new UpstreamError('The identity provider could not be reached');
      }
    }
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok || body === null || typeof body !== 'object') {
      // A refused code is the person's sign-in failing, not an outage.
      if (res.status === 400 || res.status === 401) {
        throw new UnauthenticatedError('The identity provider refused the sign-in');
      }
      throw new UpstreamError(`The identity provider answered ${res.status}`);
    }
    return body;
  }
}

function decodeJson(part: string): unknown {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (value && typeof value === 'object') return value;
  } catch {
    // Falls through to the error below.
  }
  throw new UnauthenticatedError('The ID token is malformed');
}
