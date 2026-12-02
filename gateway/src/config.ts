import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const toolMapping = z.object({
  // The tool name policy sees. Defaults to the MCP tool name.
  tool: z.string().min(1).optional(),
  // Policy param name to argument path, for example
  // { "amount_minor": "amount_cents" } or { "order_id": "order.id" }.
  params: z.record(z.string().min(1)).default({}),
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
  agents: z.array(httpAgent).min(1),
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
  // The real MCP server. The gateway starts it and talks to it over stdio.
  upstream: z.object({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    // Values can name the gateway's own environment as ${NAME}. This is how
    // the tool's credentials stay with the gateway and away from the agent.
    env: z.record(z.string()).default({}),
    cwd: z.string().optional(),
  }),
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
// so a tool never starts with an empty credential.
export function resolveEnv(
  values: Record<string, string>,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
      const found = env[name];
      if (found === undefined) {
        throw new ConfigError(`upstream.env.${key} needs ${name}, which is not set`);
      }
      return found;
    });
  }
  return out;
}
