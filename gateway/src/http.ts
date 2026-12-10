import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { HEALTH_PATH, type HttpAgent, type ListenConfig } from './config.js';
import { checkKey, gatewayKeyProblem, type KeyStatus } from './key-check.js';
import { createRiskbound, RiskboundUnavailableError } from '@riskbound/sdk';
import { createGatewayServer, endGatewayTrace, type GatewayOptions } from './proxy.js';

// What every passport starts with (ADR 0041).
const PASSPORT_PREFIX = 'rbp1.';

// What `listen.agents[].keySha256` holds for a key.
export function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

// `apiKey` is the gateway's own key, a Riskbound gateway key. Every decision
// is made with it. The agents' keys only say who is calling (ADR 0012).
export type HttpGatewayOptions = Omit<
  GatewayOptions,
  'agent' | 'allowedTools' | 'sharedUpstream' | 'passport'
> & {
  // For tests: the clock idle sessions are measured with.
  now?: () => number;
};

export interface HttpGateway {
  // The URL agents connect to, for example http://127.0.0.1:8300/mcp.
  url: string;
  // How many MCP sessions are open.
  sessionCount(): number;
  close(): Promise<void>;
}

interface Session {
  server: Server;
  transport: StreamableHTTPServerTransport;
  keyHash: string;
  // The agent's key, held in memory only, to check it again while the
  // session is open. Decisions use the gateway's own key, not this one.
  key: string;
  agent: string;
  // Set for a session opened on a passport: whose agent it is, and when the
  // passport in `key` runs out. `key` then holds the passport, and changes
  // when the agent shows a newer one.
  passport?: { holder: string; expiresAt: number };
  // When the last request arrived, and how many POSTs are still running.
  // A long-lived GET stream does not count, so an agent that only listens
  // still goes idle.
  lastActivity: number;
  inFlight: number;
}

// Serves MCP over Streamable HTTP. Every request must carry an agent key as a
// Bearer token, and the key must be one listed in `listen.agents`. Each MCP
// session belongs to the key that opened it. Its decisions are made with the
// gateway's own key, for that entry's agent name.
//
// Riskbound is asked whether the agent's key is live, and whether the
// gateway's own key is a live gateway key bound to that agent in the same
// tenant, before a session opens, and again every
// `listen.keyCheckIntervalMs`. A key that fails, or one Riskbound cannot
// vouch for, gets no session and loses the ones it has. A session idle
// longer than `listen.idleTimeoutMs` is closed. See docs/adr/0006 and 0012.
export async function startHttpGateway(
  options: HttpGatewayOptions,
): Promise<HttpGateway> {
  if (!options.config.listen) {
    throw new Error('startHttpGateway: the config has no listen block');
  }
  // Typed as defined, so the nested functions below need no assertions.
  const listen: ListenConfig = options.config.listen;
  const log = options.log ?? ((m: string) => console.error(`[riskbound-gateway] ${m}`));
  const sessions = new Map<string, Session>();
  const now = options.now ?? Date.now;
  const keyCheck = {
    baseUrl: options.config.riskbound.baseUrl,
    timeoutMs: options.config.riskbound.timeoutMs,
    fetch: options.fetch,
  };

  // Closing the server closes its transport, which aborts the session's
  // running calls: their upstream tool calls are cancelled and any wait for
  // approval stops. The shared upstream itself stays open.
  async function closeSession(id: string, why: string) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    log(`session closed for agent "${session.agent}": ${why}`);
    await endGatewayTrace(session.server);
    await session.server.close().catch(() => undefined);
  }

  // Asks Riskbound about a passport, with the gateway's own key. Riskbound
  // checks the signature, the dates, the place and whether this organisation
  // admits it. The gateway only carries the answer.
  const riskbound = createRiskbound({
    apiKey: options.apiKey,
    baseUrl: options.config.riskbound.baseUrl,
    timeoutMs: options.config.riskbound.timeoutMs,
    fetch: options.fetch,
  });
  type Shown =
    { ok: true; holder: string; expiresAt: number } | { ok: false; reason: string };
  async function showPassport(token: string): Promise<Shown> {
    const audience = listen.passports?.audience;
    if (!audience) return { ok: false, reason: 'not_admitting' };
    try {
      const answer = await riskbound.checkPassport({ passport: token, audience });
      if (!answer.admitted || !answer.passport) {
        return { ok: false, reason: answer.reason ?? 'refused' };
      }
      return {
        ok: true,
        holder: `${answer.passport.org.id}/${answer.passport.agent.name}`,
        expiresAt: Date.parse(answer.passport.expiresAt),
      };
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof RiskboundUnavailableError ? 'unreachable' : 'refused',
      };
    }
  }

  let checking = false;
  async function recheckKeys() {
    if (checking) return;
    checking = true;
    try {
      // The gateway's own key first. If it fails, no session can be served.
      if (sessions.size > 0) {
        const agents = [...new Set([...sessions.values()].map((s) => s.agent))];
        const problem = gatewayKeyProblem(
          await checkKey(options.apiKey, keyCheck),
          agents,
        );
        if (problem) {
          await Promise.all([...sessions.keys()].map((id) => closeSession(id, problem)));
          return;
        }
      }
      // A passport is shown to Riskbound again, so a holder that was
      // stopped, or an organisation taken off the list, loses its session.
      await Promise.all(
        [...sessions]
          .filter(([, s]) => s.passport)
          .map(async ([id, s]) => {
            if (s.passport!.expiresAt <= Date.now()) {
              return closeSession(id, 'its passport ran out');
            }
            const shown = await showPassport(s.key);
            if (!shown.ok) {
              return closeSession(
                id,
                `its passport is no longer admitted (${shown.reason})`,
              );
            }
          }),
      );
      const byKey = new Map<string, string[]>();
      for (const [id, s] of sessions) {
        if (s.passport) continue;
        byKey.set(s.key, [...(byKey.get(s.key) ?? []), id]);
      }
      await Promise.all(
        [...byKey].map(async ([key, ids]) => {
          const status = await checkKey(key, keyCheck);
          if (status.live) return;
          await Promise.all(ids.map((id) => closeSession(id, refusal(status))));
        }),
      );
    } finally {
      checking = false;
    }
  }

  function closeIdle() {
    const cutoff = now() - listen.idleTimeoutMs;
    for (const [id, s] of sessions) {
      if (s.inFlight === 0 && s.lastActivity <= cutoff) {
        void closeSession(id, `idle for more than ${listen.idleTimeoutMs} ms`);
      }
    }
  }

  const timers = [
    setInterval(() => void recheckKeys(), listen.keyCheckIntervalMs),
    setInterval(closeIdle, Math.max(5, Math.min(listen.idleTimeoutMs / 2, 30_000))),
  ];
  for (const t of timers) t.unref();

  // One upstream serves every session, so its tool list changes go to all.
  if (options.upstream.getServerCapabilities()?.tools) {
    options.upstream.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      for (const s of sessions.values()) {
        s.server.sendToolListChanged().catch(() => undefined);
      }
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://gateway');
    // For Docker and the reverse proxy. No key, and it says only whether
    // this gateway is up and still connected to its upstream tool server.
    if (url.pathname === HEALTH_PATH) return health(req, res);
    if (url.pathname !== listen.path) {
      return sendError(res, 404, 'Not found');
    }

    const key = bearer(req.headers.authorization);
    if (!key) {
      return sendError(res, 401, 'Send your Riskbound agent key as a Bearer token', {
        'www-authenticate': 'Bearer realm="riskbound-gateway"',
      });
    }
    const keyHash = hashKey(key);
    if (key.startsWith(PASSPORT_PREFIX)) return handlePassport(req, res, key, keyHash);
    const entry = findAgent(listen, keyHash);
    if (!entry) {
      return sendError(res, 401, 'This key is not allowed to use this gateway', {
        'www-authenticate': 'Bearer realm="riskbound-gateway", error="invalid_token"',
      });
    }

    const sessionId = req.headers['mcp-session-id'];
    if (typeof sessionId === 'string') {
      const session = sessions.get(sessionId);
      if (!session) return sendError(res, 404, 'Session not found');
      // A session stays with the key that opened it.
      if (!sameHash(session.keyHash, keyHash)) {
        return sendError(res, 403, 'This session belongs to another key');
      }
      session.lastActivity = now();
      if (req.method === 'POST') {
        session.inFlight += 1;
        res.once('close', () => {
          session.inFlight -= 1;
          session.lastActivity = now();
        });
      }
      return session.transport.handleRequest(req, res);
    }

    // A new session only for a key Riskbound says is live, and only while
    // the gateway's own key may act for this agent in the same tenant.
    const [status, own] = await Promise.all([
      checkKey(key, keyCheck),
      checkKey(options.apiKey, keyCheck),
    ]);
    if (!status.live) {
      log(`refused a session for agent "${entry.agent}": ${refusal(status)}`);
      return status.reason === 'revoked'
        ? sendError(res, 401, 'This key has been revoked or is not known to Riskbound', {
            'www-authenticate': 'Bearer realm="riskbound-gateway", error="invalid_token"',
          })
        : sendError(res, 503, 'Riskbound could not be reached to check this key');
    }
    const problem = gatewayKeyProblem(own, [entry.agent]);
    if (problem || !own.live) {
      log(`refused a session for agent "${entry.agent}": ${problem}`);
      return sendError(res, 503, 'This gateway cannot act for this agent right now');
    }
    if (status.tenantId !== own.tenantId) {
      log(`refused a session for agent "${entry.agent}": its key is for another tenant`);
      return sendError(res, 401, 'This key belongs to another Riskbound tenant', {
        'www-authenticate': 'Bearer realm="riskbound-gateway", error="invalid_token"',
      });
    }

    // No session yet. The transport accepts only an initialize request here
    // and answers anything else with 400.
    const server = createGatewayServer({
      ...options,
      agent: entry.agent,
      allowedTools: entry.allowedTools ?? options.config.allowedTools,
      sharedUpstream: true,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, {
          server,
          transport,
          keyHash,
          key,
          agent: entry.agent,
          lastActivity: now(),
          inFlight: 0,
        });
        log(`session opened for agent "${entry.agent}"`);
      },
    });
    server.onclose = () => {
      // Ends the session's run and sends its last steps.
      void endGatewayTrace(server);
      if (transport.sessionId && sessions.delete(transport.sessionId)) {
        log(`session closed for agent "${entry.agent}"`);
      }
    };
    await server.connect(transport);
    await transport.handleRequest(req, res);
    if (!transport.sessionId) await server.close();
  }

  // A request that carries a passport in place of a key (ADR 0041).
  async function handlePassport(
    req: IncomingMessage,
    res: ServerResponse,
    token: string,
    tokenHash: string,
  ) {
    const admit = listen.passports;
    const refuse = (reason: string) =>
      reason === 'unreachable'
        ? sendError(res, 503, 'Riskbound could not be reached to check this passport')
        : sendError(res, 401, `This passport is not admitted here: ${reason}`, {
            'www-authenticate': 'Bearer realm="riskbound-gateway", error="invalid_token"',
          });
    if (!admit) return refuse('not_admitting');

    const sessionId = req.headers['mcp-session-id'];
    if (typeof sessionId === 'string') {
      const session = sessions.get(sessionId);
      if (!session) return sendError(res, 404, 'Session not found');
      if (!session.passport) {
        return sendError(res, 403, 'This session belongs to another key');
      }
      if (!sameHash(session.keyHash, tokenHash)) {
        // A newer passport for the same agent keeps the session. Anyone
        // else's does not.
        const shown = await showPassport(token);
        if (!shown.ok) return refuse(shown.reason);
        if (shown.holder !== session.passport.holder) {
          return sendError(res, 403, 'This session belongs to another agent');
        }
        session.key = token;
        session.keyHash = tokenHash;
        session.passport.expiresAt = shown.expiresAt;
      } else if (session.passport.expiresAt <= Date.now()) {
        await closeSession(sessionId, 'its passport ran out');
        return refuse('expired');
      }
      session.lastActivity = now();
      if (req.method === 'POST') {
        session.inFlight += 1;
        res.once('close', () => {
          session.inFlight -= 1;
          session.lastActivity = now();
        });
      }
      return session.transport.handleRequest(req, res);
    }

    // A new session only for a passport Riskbound admits, and only while
    // the gateway's own key may act for the agent admitted agents act as.
    const [shown, own] = await Promise.all([
      showPassport(token),
      checkKey(options.apiKey, keyCheck),
    ]);
    if (!shown.ok) {
      log(`refused a session on a passport: ${shown.reason}`);
      return refuse(shown.reason);
    }
    const problem = gatewayKeyProblem(own, [admit.agent]);
    if (problem || !own.live) {
      log(`refused a session for agent "${admit.agent}": ${problem}`);
      return sendError(res, 503, 'This gateway cannot act for this agent right now');
    }

    // Filled in when the session opens. The server reads the passport from
    // it at each call, so a renewed passport is the one that is sent.
    const held: { session?: Session } = {};
    const server = createGatewayServer({
      ...options,
      agent: admit.agent,
      allowedTools: admit.allowedTools ?? options.config.allowedTools,
      sharedUpstream: true,
      passport: () => ({
        token: held.session?.key ?? token,
        audience: admit.audience,
      }),
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        held.session = {
          server,
          transport,
          keyHash: tokenHash,
          key: token,
          agent: admit.agent,
          passport: { holder: shown.holder, expiresAt: shown.expiresAt },
          lastActivity: now(),
          inFlight: 0,
        };
        sessions.set(id, held.session);
        log(`session opened for agent "${admit.agent}" on a passport of ${shown.holder}`);
      },
    });
    server.onclose = () => {
      void endGatewayTrace(server);
      if (transport.sessionId && sessions.delete(transport.sessionId)) {
        log(`session closed for agent "${admit.agent}"`);
      }
    };
    await server.connect(transport);
    await transport.handleRequest(req, res);
    if (!transport.sessionId) await server.close();
  }

  function health(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendError(res, 405, 'Use GET', { allow: 'GET, HEAD' });
    }
    const up = options.upstream.transport !== undefined;
    res.writeHead(up ? 200 : 503, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    res.end(
      req.method === 'HEAD'
        ? undefined
        : JSON.stringify({
            status: up ? 'ok' : 'unavailable',
            upstream: up ? 'connected' : 'disconnected',
          }),
    );
  }

  const httpServer = createServer((req, res) => {
    handle(req, res).catch((err) => {
      log(`HTTP request failed: ${String((err as Error)?.stack ?? err)}`);
      if (!res.headersSent) sendError(res, 500, 'Internal error');
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(listen.port, listen.host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  const address = httpServer.address() as AddressInfo;
  const host = address.family === 'IPv6' ? `[${address.address}]` : address.address;

  return {
    url: `http://${host}:${address.port}${listen.path}`,
    sessionCount: () => sessions.size,
    async close() {
      for (const t of timers) clearInterval(t);
      // Traces first, and waited for: the process may exit right after.
      await Promise.all([...sessions.values()].map((s) => endGatewayTrace(s.server)));
      await Promise.all([...sessions.values()].map((s) => s.server.close()));
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

function refusal(status: Exclude<KeyStatus, { live: true }>): string {
  return status.reason === 'revoked'
    ? `the key is revoked (${status.detail})`
    : `Riskbound could not confirm the key (${status.detail})`;
}

function bearer(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  return match ? match[1]! : null;
}

function sameHash(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function findAgent(listen: ListenConfig, keyHash: string): HttpAgent | undefined {
  // Compare every entry, so the time taken does not say which one matched.
  let found: HttpAgent | undefined;
  for (const entry of listen.agents) {
    if (sameHash(entry.keySha256, keyHash)) found = entry;
  }
  return found;
}

// A JSON-RPC error body, which MCP clients know how to read.
function sendError(
  res: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}
