import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const toolMapping = z.object({
  // The tool name policy sees. Defaults to the MCP tool name.
  tool: z.string().min(1).optional(),
  // Policy param name to argument path, for example
  // { "amount_minor": "amount_cents" } or { "order_id": "order.id" }.
  params: z.record(z.string().min(1)).default({}),
  // What the tool reaches outside the organisation, when you know: a
  // customer reads it, anyone can see it, it moves or commits money, or it
  // sends data out. A policy reads it as `context.exposure`. Left out,
  // Riskbound reads it from the tool's name, which is a guess. An empty
  // list says the tool exposes nothing.
  exposes: z.array(z.enum(['customer', 'public', 'money', 'data'])).optional(),
});

const toolList = z.array(z.string().min(1));

// One agent allowed to use an HTTP gateway. The key itself never goes in the
// file: only its SHA-256, which `riskbound-gateway hash-key` prints.
const httpAgent = z.object({
  agent: z.string().min(1),
  keySha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters')
    .transform((v) => v.toLowerCase()),
  // Replaces the top-level allowedTools for this agent.
  allowedTools: toolList.optional(),
});

// Outside agents, admitted on a passport (ADR 0041). A passport is a short
// signed statement from Riskbound about another organisation's agent. The
// gateway shows each one to Riskbound, which says whether your organisation
// admits it. Every admitted agent acts as one of your own registered
// agents, so your policy, limits and record apply to it.
const passports = z.object({
  // What a passport must have been made for: this gateway's public address.
  // A passport made for another place is refused.
  audience: z.string().trim().min(3).max(300),
  // Your registered agent that admitted agents act as. The gateway's own
  // key must be bound to it.
  agent: z.string().min(1),
  // Replaces the top-level allowedTools for admitted agents.
  allowedTools: toolList.optional(),
});

// Where the HTTP gateway answers health checks, without a key.
export const HEALTH_PATH = '/health';

const listen = z.object({
  // Loopback by default. Put TLS in front before listening anywhere else.
  host: z.string().min(1).default('127.0.0.1'),
  port: z.number().int().min(0).max(65535),
  path: z
    .string()
    .startsWith('/')
    .refine((p) => p !== HEALTH_PATH, `cannot be ${HEALTH_PATH}`)
    .default('/mcp'),
  agents: z.array(httpAgent).default([]),
  // Leave out to admit nobody on a passport.
  passports: passports.optional(),
  // How often each open session's key is checked with Riskbound again. A
  // key that is revoked, or that Riskbound cannot vouch for, loses its
  // sessions at the next check.
  keyCheckIntervalMs: z
    .number()
    .int()
    .positive()
    .default(60 * 1000),
  // A session with no request for this long is closed. A call still running,
  // such as one waiting for approval, keeps its session open.
  idleTimeoutMs: z
    .number()
    .int()
    .positive()
    .default(15 * 60 * 1000),
});

// Hosts a plain http upstream may use. Anything else must be https, so the
// upstream's credentials and the tool arguments never cross a network in
// the clear.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Headers the MCP transport sets itself. A config value would fight it.
const RESERVED_HEADERS = new Set([
  'accept',
  'connection',
  'content-length',
  'content-type',
  'host',
  'last-event-id',
  'mcp-protocol-version',
  'mcp-session-id',
  'transfer-encoding',
]);

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const hasEnvRef = (value: string) => new RegExp(ENV_REF.source).test(value);

// The real MCP server as a child process. The gateway starts it and talks
// to it over stdio.
const stdioUpstream = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  // Values can name the gateway's own environment as ${NAME}. This is how
  // the tool's credentials stay with the gateway and away from the agent.
  env: z.record(z.string()).default({}),
  cwd: z.string().optional(),
});

// The real MCP server at a URL. The gateway connects to it over MCP
// Streamable HTTP (ADR 0028).
const httpUpstream = z.object({
  url: z.string().transform((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'must be a URL' });
      return z.NEVER;
    }
    const problem = upstreamUrlProblem(url);
    if (problem) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
      return z.NEVER;
    }
    return url.href;
  }),
  // Sent on every request to the upstream, for example
  // { "Authorization": "Bearer ${PAYMENTS_MCP_TOKEN}" }. Every value must
  // name the gateway's environment as ${NAME}, so no secret sits in the file.
  headers: z
    .record(
      z
        .string()
        .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, 'is not a valid header name')
        .refine((name) => !RESERVED_HEADERS.has(name.toLowerCase()), {
          message: 'is set by the gateway and cannot be configured',
        }),
      z.string().refine(hasEnvRef, {
        message: 'must take its value from the environment, as ${NAME}',
      }),
    )
    .default({}),
});

// One object with every field optional, so a config that mixes the two kinds
// gets a clear message. It is then narrowed to one kind or the other.
const upstream = z
  .object({ command: z.unknown(), url: z.unknown() })
  .passthrough()
  .transform((raw, ctx) => {
    const hasCommand = raw.command !== undefined;
    const hasUrl = raw.url !== undefined;
    const fail = (message: string) => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      return z.NEVER;
    };
    if (hasCommand && hasUrl) return fail('give command or url, not both');
    if (!hasCommand && !hasUrl) return fail('needs a command or a url');
    const mixed = hasUrl
      ? ['args', 'env', 'cwd'].filter((k) => raw[k] !== undefined)
      : ['headers'].filter((k) => raw[k] !== undefined);
    if (mixed.length > 0) {
      return fail(
        `${mixed.join(', ')} cannot be used with ${hasUrl ? 'url' : 'command'}`,
      );
    }
    const parsed = (hasUrl ? httpUpstream : stdioUpstream).safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue(issue);
      return z.NEVER;
    }
    return parsed.data;
  });

// Why a URL cannot be an upstream, or null when it can.
function upstreamUrlProblem(url: URL): string | null {
  if (url.username || url.password) {
    return 'must not hold a user name or password. Use headers';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return null;
  return 'must be https, unless the host is localhost, 127.0.0.1 or [::1]';
}

const configSchema = z.object({
  // The registered agent this gateway acts for over stdio. Over HTTP each
  // entry in listen.agents names its own.
  agent: z.string().min(1).optional(),
  // Serve MCP over Streamable HTTP instead of stdio.
  listen: listen.optional(),
  riskbound: z.object({
    baseUrl: z.string().url(),
    // The gateway's own key, a Riskbound gateway key, is read from this
    // environment variable, never from the file. It is used over stdio and
    // over HTTP (ADR 0012).
    apiKeyEnv: z.string().min(1).default('RISKBOUND_API_KEY'),
    failMode: z.enum(['closed', 'open']).default('closed'),
    timeoutMs: z.number().int().positive().default(3000),
    approvalTimeoutMs: z
      .number()
      .int()
      .positive()
      .default(15 * 60 * 1000),
    approvalPollMs: z.number().int().positive().default(2000),
  }),
  // Traces (docs/adr/0029). The gateway records each tool call as a step
  // of a run: its name, timing and outcome, tied to the decision Riskbound
  // made. One run for each session over HTTP, or for the process over
  // stdio. Riskbound saw these calls itself, unlike steps an agent reports.
  traces: z
    .object({
      enabled: z.boolean().default(true),
      // What happens to the arguments and the result of each call.
      // none: hashed here. The text never leaves the gateway.
      // screen: also sent to Riskbound, which reads it for secrets,
      //   personal data and injected wording, and drops it.
      // store: also kept for a reviewer, if the organisation has turned
      //   storing on.
      content: z.enum(['none', 'screen', 'store']).default('none'),
    })
    .default({}),
  // What each tool sends back is checked before the agent reads it
  // (docs/adr/0037): Riskbound reads the text for secrets, personal data
  // and injected instructions, and the organisation's rules for
  // Action::"receive" decide. Read-only tools are checked too: a lookup is
  // where injected wording usually arrives. The text is read and dropped.
  results: z
    .object({
      check: z.boolean().default(true),
    })
    .default({}),
  // The gateway tells Riskbound which tools the agent is offered, by a hash
  // of each definition, so a person can approve them and is told when one
  // changes afterwards (docs/adr/0038). Where the organisation accepts
  // approved tools only, the gateway hides and refuses the rest.
  approvedTools: z
    .object({
      report: z.boolean().default(true),
    })
    .default({}),
  // The real MCP server: a command to start, or a URL to connect to.
  upstream,
  // Tools forwarded without a check, such as lookups. Keep this list short.
  readOnlyTools: toolList.default([]),
  // When set, the only tools the agent sees and may call. Read-only tools
  // must be listed too.
  allowedTools: toolList.optional(),
  tools: z.record(toolMapping).default({}),
});

export type GatewayConfig = z.infer<typeof configSchema>;
export type ToolMapping = z.infer<typeof toolMapping>;
export type HttpAgent = z.infer<typeof httpAgent>;
export type ListenConfig = z.infer<typeof listen>;
export type PassportsConfig = z.infer<typeof passports>;
export type StdioUpstream = z.infer<typeof stdioUpstream>;
export type HttpUpstream = z.infer<typeof httpUpstream>;
export type UpstreamConfig = StdioUpstream | HttpUpstream;

export function isHttpUpstream(upstream: UpstreamConfig): upstream is HttpUpstream {
  return 'url' in upstream;
}

export class ConfigError extends Error {}

export function parseConfig(raw: unknown): GatewayConfig {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid gateway config:\n${lines.join('\n')}`);
  }
  const overlap = parsed.data.readOnlyTools.filter((t) => t in parsed.data.tools);
  if (overlap.length > 0) {
    throw new ConfigError(
      `Invalid gateway config: ${overlap.join(', ')} cannot be both read-only and mapped`,
    );
  }
  const config = parsed.data;
  if (!config.listen && !config.agent) {
    throw new ConfigError('Invalid gateway config: agent is required without listen');
  }
  if (config.listen && config.listen.agents.length === 0 && !config.listen.passports) {
    throw new ConfigError(
      'Invalid gateway config: listen needs agents, passports, or both',
    );
  }
  const hashes = config.listen?.agents.map((a) => a.keySha256) ?? [];
  if (new Set(hashes).size !== hashes.length) {
    throw new ConfigError('Invalid gateway config: listen.agents repeats a key');
  }
  return config;
}

export async function loadConfig(path: string): Promise<GatewayConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    throw new ConfigError(
      `Cannot read gateway config at ${path}: ${(err as Error).message}`,
    );
  }
  return parseConfig(raw);
}

// Replaces ${NAME} with the value from `env`. A missing variable is an error,
// so a tool never starts with an empty credential. `where` names the config
// field in that error.
export function resolveEnv(
  values: Record<string, string>,
  env: NodeJS.ProcessEnv,
  where = 'upstream.env',
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = value.replace(ENV_REF, (_, name: string) => {
      const found = env[name];
      if (found === undefined) {
        throw new ConfigError(`${where}.${key} needs ${name}, which is not set`);
      }
      return found;
    });
  }
  return out;
}

// The headers for an HTTP upstream, filled from `env`. Stricter than
// resolveEnv: an empty variable is refused, and so is a value that could
// not be a header. The error never holds the value itself.
export function resolveHeaders(
  headers: Record<string, string>,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    for (const [, ref] of value.matchAll(ENV_REF)) {
      if (env[ref!] === '') {
        throw new ConfigError(`upstream.headers.${name} needs ${ref}, which is empty`);
      }
    }
    const resolved = resolveEnv({ [name]: value }, env, 'upstream.headers')[name]!;
    // Visible ASCII, spaces and tabs only. This also rules out line breaks.
    if (!/^[\t\x20-\x7e]+$/.test(resolved)) {
      throw new ConfigError(
        `upstream.headers.${name} holds a character that cannot go in a header`,
      );
    }
    out[name] = resolved;
  }
  return out;
}
