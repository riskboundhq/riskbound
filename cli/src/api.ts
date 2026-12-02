import { CliError } from './context.ts';

// A small client for the Riskbound API, with errors a person can act on.

export class ApiError extends CliError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class Api {
  constructor(
    private readonly fetchImpl: typeof fetch,
    readonly baseUrl: string,
    private readonly key: string | null,
  ) {}

  async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(this.key ? { authorization: `Bearer ${this.key}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          'x-riskbound-client': 'cli',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new CliError(
        `Cannot reach the Riskbound API at ${this.baseUrl}. Is it running? Try \`riskbound status\`, or \`riskbound up\`.`,
      );
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (res.ok) return data as T;
    throw new ApiError(describe(res.status, data), res.status);
  }
}

function describe(status: number, data: unknown): string {
  const message = messageOf(data);
  if (status === 401) {
    return `The API refused the key (401${message ? `: ${message}` : ''}). Check RISKBOUND_ADMIN_KEY or the credentials file.`;
  }
  if (status === 403) return `The key may not do this (403${message ? `: ${message}` : ''}).`;
  return `The API answered ${status}${message ? `: ${message}` : ''}`;
}

function messageOf(data: unknown): string {
  if (typeof data === 'string') return data.slice(0, 500);
  if (data && typeof data === 'object' && 'message' in data) {
    const m = (data as { message: unknown }).message;
    return Array.isArray(m) ? m.join('; ') : String(m);
  }
  return '';
}

// The admin key as the API prints it on first start in self-host mode, and
// as create-tenant prints it. Only the shape is relied on, not the words
// around it. The last one wins, so a key printed after a reset is the one
// used.
const ADMIN_KEY = /\brb_admin_[A-Za-z0-9_-]{20,}/g;

export function findAdminKey(text: string): string | null {
  const all = text.match(ADMIN_KEY);
  return all ? all[all.length - 1]! : null;
}
