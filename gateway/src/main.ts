#!/usr/bin/env node
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadConfig, resolveEnv } from './config.js';
import { hashKey, startHttpGateway } from './http.js';
import { checkKey, gatewayKeyProblem } from './key-check.js';
import { createGatewayServer } from './proxy.js';

// Everything the gateway says goes to stderr. stdout carries MCP.
const log = (message: string) => console.error(`[riskbound-gateway] ${message}`);

function configPath(argv: string[]): string {
  const i = argv.indexOf('--config');
  const path = i >= 0 ? argv[i + 1] : process.env.RISKBOUND_GATEWAY_CONFIG;
  if (!path)
    throw new ConfigError('Pass --config <file> or set RISKBOUND_GATEWAY_CONFIG');
  return path;
}

// `riskbound-gateway hash-key` reads an agent key on stdin and prints the
// SHA-256 that goes in listen.agents. This is the one command that writes to
// stdout, because it does not speak MCP.
async function printKeyHash() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const key = Buffer.concat(chunks).toString('utf8').trim();
  if (!key) throw new ConfigError('Pipe the agent key in on stdin');
  process.stdout.write(`${hashKey(key)}\n`);
}

async function main() {
  if (process.argv[2] === 'hash-key') return printKeyHash();

  const config = await loadConfig(configPath(process.argv));
  // The gateway's own key, a Riskbound gateway key, in both modes. Over HTTP
  // each agent also brings its own key, which only says who is calling.
  const apiKey = process.env[config.riskbound.apiKeyEnv];
  if (!apiKey) throw new ConfigError(`${config.riskbound.apiKeyEnv} is not set`);

  // Refuse to start with a key that cannot mark its decisions as made through
  // the gateway, such as an agent key. Riskbound would block every checked
  // call from it. Fail closed: no clear yes, no start (ADR 0012).
  // Without a listen block, parseConfig has already required config.agent.
  const agents = config.listen
    ? [...new Set(config.listen.agents.map((a) => a.agent))]
    : [config.agent!];
  const problem = gatewayKeyProblem(
    await checkKey(apiKey, {
      baseUrl: config.riskbound.baseUrl,
      timeoutMs: config.riskbound.timeoutMs,
    }),
    agents,
  );
  if (problem) {
    throw new ConfigError(`Cannot start: ${problem}. Set ${config.riskbound.apiKeyEnv}.`);
  }

  // Start the real server with a minimal environment plus what the config
  // names, so the agent's environment does not leak into the tool.
  const upstream = new Client({ name: 'riskbound-gateway', version: '0.1.0' });
  await upstream.connect(
    new StdioClientTransport({
      command: config.upstream.command,
      args: config.upstream.args,
      cwd: config.upstream.cwd,
      env: {
        ...getDefaultEnvironment(),
        ...resolveEnv(config.upstream.env, process.env),
      },
      stderr: 'inherit',
    }),
  );

  const debug = process.env.RISKBOUND_GATEWAY_DEBUG === '1';
  const onTiming = debug
    ? (t: { tool: string; decisionMs: number; outcome: string }) =>
        log(`${t.tool}: ${t.outcome}, decision in ${t.decisionMs.toFixed(1)} ms`)
    : undefined;

  let closeServer: () => Promise<void>;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await closeServer().catch(() => undefined);
    await upstream.close().catch(() => undefined);
    process.exit(0);
  };

  if (config.listen) {
    const gateway = await startHttpGateway({ config, upstream, apiKey, log, onTiming });
    closeServer = () => gateway.close();
    log(
      `ready: listening on ${gateway.url} for ${config.listen.agents.length} agent key(s), ` +
        `upstream "${config.upstream.command}"`,
    );
  } else {
    const server = createGatewayServer({
      config,
      upstream,
      apiKey,
      log,
      onTiming,
    });
    closeServer = () => server.close();
    server.onclose = () => void shutdown();
    await server.connect(new StdioServerTransport());
    log(`ready: agent "${config.agent}", upstream "${config.upstream.command}"`);
  }

  upstream.onclose = () => {
    log('the upstream server stopped');
    void shutdown();
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  log(err instanceof ConfigError ? err.message : String(err?.stack ?? err));
  process.exit(1);
});
