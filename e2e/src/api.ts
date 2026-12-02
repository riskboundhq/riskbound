// A small client for the public API, with the admin key. Plain fetch, so
// the tests see exactly what a caller sees.
import { apiUrl } from './target';

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    what: string,
  ) {
    super(`${what} answered ${status}: ${JSON.stringify(body)}`);
  }
}

export interface Api {
  raw(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown; text: string }>;
  get<T = any>(path: string): Promise<T>;
  post<T = any>(path: string, body?: unknown): Promise<T>;
}

export function api(key: string): Api {
  const raw = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON, such as the evidence export. Keep the text.
    }
    return { status: res.status, body: parsed, text };
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await raw(method, path, body);
    if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, r.body, `${method} ${path}`);
    return r.body as any;
  };
  return {
    raw,
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body ?? {}),
  };
}

// Whether a route exists on the server under test. Standards packs, Insure,
// SSO and gateway keys are switched on by this, so the suite also runs
// against a server without them.
//
// Nest answers an unknown route with 404 "Cannot GET <path>". Anything
// else, a 200 or a 400 for a bad query, means the route is there. A 5xx is
// neither, and fails the test instead of silently skipping it.
export async function hasRoute(a: Api, path: string): Promise<boolean> {
  const r = await a.raw('GET', path);
  if (r.status >= 500) throw new ApiError(r.status, r.body, `Probing GET ${path}`);
  // 402: an Enterprise route on a Community server (docs/adr/0018).
  if (r.status === 402) return false;
  if (r.status !== 404) return true;
  const message = (r.body as { message?: unknown } | null)?.message;
  return !(typeof message === 'string' && message.startsWith('Cannot GET'));
}

export type EnterpriseFeature = 'sso' | 'kms_signing' | 'evidence_sealing' | 'insure';

// Which edition the server runs, from GET /v1/edition. Null on a server too
// old to say, which then has every feature it has routes for.
export async function serverEdition(): Promise<{
  edition: 'community' | 'enterprise';
  features: EnterpriseFeature[];
} | null> {
  const res = await fetch(`${apiUrl}/v1/edition`, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(res.status, await res.text(), 'GET /v1/edition');
  return res.json();
}

// Whether the server runs an Enterprise feature: the edition says so, or,
// on an older server, the route is there.
export async function hasFeature(a: Api, feature: EnterpriseFeature, probe: string): Promise<boolean> {
  const edition = await serverEdition();
  if (edition) return edition.features.includes(feature);
  return hasRoute(a, probe);
}

// Polls until check returns a value, or fails after timeoutMs.
export async function waitFor<T>(
  what: string,
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 30_000,
  everyMs = 250,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
