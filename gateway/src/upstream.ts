import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ConfigError,
  isHttpUpstream,
  resolveEnv,
  resolveHeaders,
  type UpstreamConfig,
} from './config.js';

export interface Upstream {
  // An open client to the real MCP server.
  client: Client;
  // Ends the upstream session, if there is one, and closes the client.
  close(): Promise<void>;
}

export interface ConnectUpstreamOptions {
  // Where ${NAME} values come from. Defaults to the gateway's environment.
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  // For tests.
  fetch?: typeof fetch;
}

// How long shutdown waits for the upstream to end its session.
const END_SESSION_MS = 2000;

// The upstream as it may be logged: the command, or the URL without its
// query string, which can hold a credential.
export function describeUpstream(upstream: UpstreamConfig): string {
  if (!isHttpUpstream(upstream)) return upstream.command;
  const url = new URL(upstream.url);
  return `${url.origin}${url.pathname}`;
}

// Connects to the real MCP server: starts it as a child process over stdio,
// or opens an MCP Streamable HTTP session to its URL (ADR 0028).
//
// A failure here throws, and the gateway does not start. After that, an
// HTTP upstream that cannot be reached fails each call on its own: the
// error goes back to the agent and nothing is forwarded.
export async function connectUpstream(
  upstream: UpstreamConfig,
  options: ConnectUpstreamOptions = {},
): Promise<Upstream> {
  const env = options.env ?? process.env;
  const client = new Client({ name: 'riskbound-gateway', version: '0.1.0' });

  if (!isHttpUpstream(upstream)) {
    // A minimal environment plus what the config names, so the agent's
    // environment does not leak into the tool.
    await client.connect(
      new StdioClientTransport({
        command: upstream.command,
        args: upstream.args,
        cwd: upstream.cwd,
        env: { ...getDefaultEnvironment(), ...resolveEnv(upstream.env, env) },
        stderr: 'inherit',
      }),
    );
    return { client, close: () => client.close() };
  }

  const log = options.log ?? ((m: string) => console.error(`[riskbound-gateway] ${m}`));
  const where = describeUpstream(upstream);
  const baseFetch = options.fetch ?? fetch;
  let lost = false;

  // The upstream answers 404 to a request that names a session it no longer
  // has, for example after it restarts. The MCP client does not open a new
  // one by itself, so every later call would fail while the gateway still
  // looked healthy. Close the client instead. The gateway then stops, as it
  // does when a stdio upstream exits, and whatever runs it starts it again.
  const watchedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await baseFetch(input, init);
    if (res.status === 404 && !lost && new Headers(init?.headers).has('mcp-session-id')) {
      lost = true;
      log(`the upstream at ${where} no longer has this session`);
      setImmediate(() => void client.close().catch(() => undefined));
    }
    return res;
  }) as typeof fetch;

  const transport = new StreamableHTTPClientTransport(new URL(upstream.url), {
    // These headers go on every request to the upstream, and nowhere else.
    requestInit: { headers: resolveHeaders(upstream.headers, env) },
    // A redirect to another origin is not followed, so the headers above
    // never reach a host the config did not name. This is the SDK default.
    // It is spelled out because the credentials depend on it.
    redirectPolicy: 'same-origin',
    fetch: watchedFetch,
  });

  try {
    await client.connect(transport);
  } catch (err) {
    await client.close().catch(() => undefined);
    throw new ConfigError(
      `Cannot start: no MCP session with the upstream at ${where} (${(err as Error).message})`,
    );
  }

  return {
    client,
    async close() {
      // Tell the upstream the session is over, but do not wait long for it.
      if (!lost && transport.sessionId) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          transport.terminateSession().catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, END_SESSION_MS);
            timer.unref();
          }),
        ]);
        clearTimeout(timer);
      }
      await client.close();
    },
  };
}
