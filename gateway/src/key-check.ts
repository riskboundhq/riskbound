// Asks Riskbound whether a key is still live, with GET /v1/auth/key.
// The HTTP gateway calls this for each agent key when a session opens and
// again on an interval, so a revoked key is cut off, read-only tools
// included. It also checks the gateway's own key this way (ADR 0012).
//
// Only a 200 with a tenant id counts as live. Anything else is not: 401 or
// 403 means the key is revoked or unknown, and any other answer, a timeout
// or a network error means Riskbound could not say. Both refuse (fail
// closed), the same as decisions.

export type KeyStatus =
  | { live: true; tenantId: string; role: string; agents: string[] }
  | { live: false; reason: 'revoked' | 'unavailable'; detail: string };

export interface KeyCheckOptions {
  baseUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export async function checkKey(
  key: string,
  options: KeyCheckOptions,
): Promise<KeyStatus> {
  const fetchImpl = options.fetch ?? fetch;
  const url = `${options.baseUrl.replace(/\/+$/, '')}/v1/auth/key`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (err) {
    return { live: false, reason: 'unavailable', detail: String(err) };
  }

  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => undefined);
    return { live: false, reason: 'revoked', detail: `Riskbound answered ${res.status}` };
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    return {
      live: false,
      reason: 'unavailable',
      detail: `Riskbound answered ${res.status}`,
    };
  }

  try {
    const body = (await res.json()) as {
      tenantId?: unknown;
      role?: unknown;
      agents?: unknown;
    };
    if (typeof body.tenantId === 'string' && typeof body.role === 'string') {
      const agents = Array.isArray(body.agents)
        ? body.agents.filter((a): a is string => typeof a === 'string')
        : [];
      return { live: true, tenantId: body.tenantId, role: body.role, agents };
    }
  } catch {
    // Falls through: an unreadable answer is not a yes.
  }
  return {
    live: false,
    reason: 'unavailable',
    detail: 'Riskbound sent an unreadable answer',
  };
}

// Why the gateway's own key cannot be used, or null when it can. The key
// must be live, have the gateway role, and be bound to every agent this
// gateway acts for. Only a gateway key can mark a decision as made through
// the gateway (ADR 0012).
export function gatewayKeyProblem(status: KeyStatus, agents: string[]): string | null {
  if (!status.live) {
    return status.reason === 'revoked'
      ? `the gateway key is revoked or unknown (${status.detail})`
      : `Riskbound could not confirm the gateway key (${status.detail})`;
  }
  if (status.role !== 'gateway') {
    return `the key has role "${status.role}", and the gateway needs a gateway key`;
  }
  const unbound = agents.filter((a) => !status.agents.includes(a));
  if (unbound.length > 0) {
    return `the gateway key is not bound to: ${unbound.join(', ')}`;
  }
  return null;
}
