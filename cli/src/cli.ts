import { parseArgs, type ParseArgsConfig } from 'node:util';
import {
  apiFor,
  keysCreate,
  keysList,
  policyPush,
  attackTest,
  feed,
  policyReplay,
  policyTest,
  quickstart,
} from './commands/api-commands.ts';
import {
  ensureCodingPolicy,
  HOOK_AGENT,
  type HookScope,
  installHook,
  runHook,
  uninstallHook,
} from './commands/hook.ts';
import { down, init, logs, status, uninstall, up, upgrade } from './commands/stack.ts';
import { scan } from './commands/scan.ts';
import { verify } from './commands/verify.ts';
import { CliError, type Context } from './context.ts';
import { findDir } from './install.ts';

// Reads the command line and runs one command. Returns the exit code.
// No telemetry: the only network calls are to Docker and to your own API.

export const HELP = `riskbound: run Riskbound on your own machine.

Usage: riskbound <command> [options]

Set up and run
  init [--here] [--owner <org>] [--version <tag>]
                        Make ~/.riskbound/ (or ./riskbound/) with a compose file,
                        generated secrets and config.json
  up [--gateway] [--no-pull]
                        Pull images, migrate, start, wait for health, and print
                        the dashboard URL and the first admin key
  down                  Stop everything. Data is kept
  status                Show what is running
  logs [service] [-f] [--tail <n>]
                        Show logs: api, dashboard, gateway, postgres, redis
  upgrade [--version <tag>]
                        Pull newer images, migrate and restart
  uninstall [--yes]     Stop and delete everything, data included. Asks first

Use it
  quickstart [--agent <name>]
                        See it work: makes a starter refund policy live (if no
                        policy is), registers a sample agent with a key, and
                        checks three sample refunds: one allowed, one held
                        for a person, one blocked. Prints what your agent needs
  scan [folder] [--json] [--gateway-host <host>] [--fail-on-uncovered]
                        Find the tool servers and agent code in a folder, and
                        say which have Riskbound in front. Reads files on this
                        machine only: no account, nothing sent anywhere
  attack-test [--json]  Try known attacks against your live policy and setup:
                        injected wording, secrets, a hundred times the largest amount,
                        a tool no rule names. Nothing is changed and no tool is
                        called. Exits 1 if a check that must pass failed
  feed [--after <seq>] [--category <list>] [--follow]
                        Print the security feed as JSON lines, oldest first:
                        decisions, approvals, alerts, sign-ins and changes,
                        with nothing an action carried. --follow keeps
                        reading. Pipe it to your log collector
  keys create --agent <name> [--name <label>]
                        Make a key for one agent (registers the agent if new).
                        The key works for that agent and no other
  keys list [--json]    List every key, with the agents each may act for
  policy test <file> --tool <tool> [--params <json>] [--agent <name>]
                [--spent-today <minor>] [--expect <outcome>]
  policy test <file> --cases <cases.json>
                        Try a Cedar policy with the simulator. Nothing goes live
  policy replay <file> [--days <n>] [--agent <name>] [--tool <tool>]
                [--json] [--fail-on-change]
                        See what a policy would have decided for past actions.
                        Nothing is stored. --fail-on-change exits 1 if any
                        decision would differ
  policy push <file> [--note <text>] [--draft]
                        Store a policy as a new version and make it live
  verify <export> [--public-key <pem>]... [--seal <file>]... [--require-signed] [--json]
                        Check an evidence export offline

Coding agents
  hook install claude-code [--scope user|project] [--agent <name>] [--add-rules]
                        Make an agent key and add the Riskbound hook to Claude
                        Code's settings, so its commands, file reads and edits
                        and web requests are checked before they run
                        --add-rules adds the coding-agent rules to the live
                        policy without asking
  hook uninstall claude-code [--scope user|project]
                        Take the hook out of Claude Code's settings
  hook claude-code      What Claude Code runs. Reads the tool call on stdin

Options for every command
  --dir <path>          The install folder. Default: $RISKBOUND_HOME, then
                        ./riskbound if it exists, then ~/.riskbound
  -h, --help            Show this help
  -v, --version         Show the version

quickstart, keys and policy use RISKBOUND_URL and RISKBOUND_ADMIN_KEY when both
are set, so they also work against a Riskbound server elsewhere.
(RISKBOUND_API_URL, the older name for RISKBOUND_URL, still works.)`;

type Options = NonNullable<ParseArgsConfig['options']>;

const COMMON: Options = {
  dir: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

function parse(args: string[], options: Options) {
  try {
    return parseArgs({ args, options: { ...COMMON, ...options }, allowPositionals: true, strict: true });
  } catch (err) {
    throw new CliError(`${(err as Error).message}\nSee: riskbound --help`, 2);
  }
}

function port(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new CliError(`--${name} must be a port number.`, 2);
  return n;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function strs(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

function noExtra(positionals: string[], allowed: number, usage: string): void {
  if (positionals.length > allowed) throw new CliError(`Unexpected argument: ${positionals[allowed]}\nUsage: ${usage}`, 2);
}

export async function runCli(argv: string[], ctx: Context): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    ctx.io.out(HELP);
    return 0;
  }
  if (command === '-v' || command === '--version' || command === 'version') {
    ctx.io.out(`riskbound ${ctx.version}`);
    return 0;
  }

  const dirOf = (values: Record<string, unknown>) =>
    findDir({ dirFlag: str(values.dir), env: ctx.env, cwd: ctx.cwd, home: ctx.home });

  switch (command) {
    case 'init': {
      const { values, positionals } = parse(rest, {
        here: { type: 'boolean' },
        owner: { type: 'string' },
        registry: { type: 'string' },
        version: { type: 'string' },
        'api-port': { type: 'string' },
        'dashboard-port': { type: 'string' },
        'gateway-port': { type: 'string' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound init [--here]');
      await init(ctx, {
        here: values.here === true,
        dir: str(values.dir),
        owner: str(values.owner),
        registry: str(values.registry),
        imageTag: str(values.version),
        apiPort: port(values['api-port'], 'api-port'),
        dashboardPort: port(values['dashboard-port'], 'dashboard-port'),
        gatewayPort: port(values['gateway-port'], 'gateway-port'),
      });
      return 0;
    }
    case 'up': {
      const { values, positionals } = parse(rest, {
        gateway: { type: 'boolean' },
        'no-pull': { type: 'boolean' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound up [--gateway] [--no-pull]');
      await up(ctx, { dir: dirOf(values), gateway: values.gateway === true, pull: values['no-pull'] !== true });
      return 0;
    }
    case 'down': {
      const { values, positionals } = parse(rest, {});
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound down');
      await down(ctx, { dir: dirOf(values) });
      return 0;
    }
    case 'status': {
      const { values, positionals } = parse(rest, {});
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound status');
      return (await status(ctx, { dir: dirOf(values) })) ? 0 : 1;
    }
    case 'logs': {
      const { values, positionals } = parse(rest, {
        follow: { type: 'boolean', short: 'f' },
        tail: { type: 'string' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 1, 'riskbound logs [service] [-f] [--tail <n>]');
      return logs(ctx, {
        dir: dirOf(values),
        service: positionals[0],
        follow: values.follow === true,
        tail: str(values.tail),
      });
    }
    case 'upgrade': {
      const { values, positionals } = parse(rest, {
        version: { type: 'string' },
        'no-pull': { type: 'boolean' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound upgrade [--version <tag>]');
      await upgrade(ctx, { dir: dirOf(values), imageTag: str(values.version), pull: values['no-pull'] !== true });
      return 0;
    }
    case 'uninstall': {
      const { values, positionals } = parse(rest, { yes: { type: 'boolean', short: 'y' } });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound uninstall [--yes]');
      await uninstall(ctx, { dir: dirOf(values), yes: values.yes === true });
      return 0;
    }
    case 'hook': {
      const [sub, target, ...args] = rest;
      if (sub === 'claude-code' && target === undefined) {
        return runHook(ctx, await ctx.readStdin());
      }
      const usage =
        'Usage: riskbound hook install claude-code [--scope user|project] [--agent <name>] [--add-rules], or riskbound hook uninstall claude-code';
      if ((sub !== 'install' && sub !== 'uninstall') || target !== 'claude-code') {
        throw new CliError(usage, 2);
      }
      const { values, positionals } = parse(args, {
        scope: { type: 'string' },
        agent: { type: 'string' },
        'add-rules': { type: 'boolean' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, usage);
      const scope = (str(values.scope) ?? 'user') as HookScope;
      if (scope !== 'user' && scope !== 'project') throw new CliError('--scope is user or project.', 2);
      if (sub === 'uninstall') {
        const file = uninstallHook(ctx, scope);
        ctx.io.out(file ? `Removed the Riskbound hook from ${file}.` : 'No Claude Code settings file to change.');
        return 0;
      }
      const agent = str(values.agent) ?? HOOK_AGENT;
      const dir = dirOf(values);
      const api = apiFor(ctx, dir);
      const created = await keysCreate(ctx, { dir, agent, name: `${agent} (Claude Code hook)`, quiet: true });
      const file = installHook(ctx, {
        scope,
        config: { apiUrl: api.baseUrl, agent, agentKey: created.key },
      });
      ctx.io.out(`Claude Code now asks Riskbound before each command, file read or edit, and web request.`);
      ctx.io.out(`  Agent      ${agent}`);
      ctx.io.out(`  Settings   ${file}`);
      ctx.io.out(`  Key        saved to ~/.riskbound/hooks/claude-code.json (only you can read it)`);
      ctx.io.out('');
      await ensureCodingPolicy(ctx, api, 'riskbound hook install', { addRules: values['add-rules'] === true });
      ctx.io.out('Restart Claude Code to load the hook. Approvals wait in the dashboard.');
      return 0;
    }
    case 'quickstart': {
      const { values, positionals } = parse(rest, { agent: { type: 'string' } });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound quickstart [--agent <name>]');
      await quickstart(ctx, { dir: dirOf(values), agent: str(values.agent) });
      return 0;
    }
    case 'scan': {
      const { values, positionals } = parse(rest, {
        json: { type: 'boolean' },
        'gateway-host': { type: 'string', multiple: true },
        'fail-on-uncovered': { type: 'boolean' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 1, 'riskbound scan [folder]');
      const covered = scan(ctx, {
        folder: positionals[0] ?? '.',
        json: values.json === true,
        gatewayHosts: strs(values['gateway-host']),
      });
      return values['fail-on-uncovered'] === true && !covered ? 1 : 0;
    }
    case 'attack-test': {
      const { values, positionals } = parse(rest, { json: { type: 'boolean' } });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound attack-test [--json]');
      const holds = await attackTest(ctx, { dir: dirOf(values), json: values.json === true });
      return holds ? 0 : 1;
    }
    case 'feed': {
      const { values, positionals } = parse(rest, {
        after: { type: 'string' },
        category: { type: 'string' },
        follow: { type: 'boolean' },
      });
      if (values.help) return help(ctx);
      noExtra(positionals, 0, 'riskbound feed [--after <seq>] [--category <list>] [--follow]');
      const after = values.after === undefined ? 0 : Number(values.after);
      if (!Number.isInteger(after) || after < 0) {
        throw new CliError('--after must be a whole number, 0 or more.', 2);
      }
      const next = await feed(ctx, {
        dir: dirOf(values),
        after,
        category: str(values.category),
        follow: values.follow === true,
      });
      // Where to start next time, kept off standard output so the output
      // stays one JSON item on each line.
      ctx.io.err(`Read up to ${next}. Next time: riskbound feed --after ${next}`);
      return 0;
    }
    case 'keys': {
      const [sub, ...args] = rest;
      if (sub === 'create') {
        const { values, positionals } = parse(args, {
          agent: { type: 'string' },
          name: { type: 'string' },
        });
        if (values.help) return help(ctx);
        noExtra(positionals, 0, 'riskbound keys create --agent <name>');
        const agent = str(values.agent);
        if (!agent) throw new CliError('Say which agent: riskbound keys create --agent <name>', 2);
        await keysCreate(ctx, { dir: dirOf(values), agent, name: str(values.name) });
        return 0;
      }
      if (sub === 'list') {
        const { values, positionals } = parse(args, { json: { type: 'boolean' } });
        if (values.help) return help(ctx);
        noExtra(positionals, 0, 'riskbound keys list [--json]');
        await keysList(ctx, { dir: dirOf(values), json: values.json === true });
        return 0;
      }
      throw new CliError('Usage: riskbound keys create --agent <name>, or riskbound keys list', 2);
    }
    case 'policy': {
      const [sub, ...args] = rest;
      if (sub === 'test') {
        const { values, positionals } = parse(args, {
          agent: { type: 'string' },
          tool: { type: 'string' },
          params: { type: 'string' },
          'spent-today': { type: 'string' },
          'dry-run-supported': { type: 'boolean' },
          expect: { type: 'string' },
          cases: { type: 'string' },
        });
        if (values.help) return help(ctx);
        const file = positionals[0];
        if (!file) throw new CliError('Usage: riskbound policy test <file> --tool <tool> [--params <json>]', 2);
        noExtra(positionals, 1, 'riskbound policy test <file> ...');
        const ok = await policyTest(ctx, {
          dir: dirOf(values),
          file,
          agent: str(values.agent),
          tool: str(values.tool),
          params: str(values.params),
          spentToday: str(values['spent-today']),
          dryRunSupported: values['dry-run-supported'] === true ? true : undefined,
          expect: str(values.expect),
          cases: str(values.cases),
        });
        return ok ? 0 : 1;
      }
      if (sub === 'replay') {
        const { values, positionals } = parse(args, {
          days: { type: 'string' },
          agent: { type: 'string' },
          tool: { type: 'string' },
          'fail-on-change': { type: 'boolean' },
          json: { type: 'boolean' },
        });
        if (values.help) return help(ctx);
        const file = positionals[0];
        if (!file) throw new CliError('Usage: riskbound policy replay <file> [--days <n>] [--agent <name>] [--tool <tool>]', 2);
        noExtra(positionals, 1, 'riskbound policy replay <file> ...');
        const ok = await policyReplay(ctx, {
          dir: dirOf(values),
          file,
          days: str(values.days),
          agent: str(values.agent),
          tool: str(values.tool),
          json: values.json === true,
          failOnChange: values['fail-on-change'] === true,
        });
        return ok ? 0 : 1;
      }
      if (sub === 'push') {
        const { values, positionals } = parse(args, {
          note: { type: 'string' },
          draft: { type: 'boolean' },
        });
        if (values.help) return help(ctx);
        const file = positionals[0];
        if (!file) throw new CliError('Usage: riskbound policy push <file> [--note <text>] [--draft]', 2);
        noExtra(positionals, 1, 'riskbound policy push <file>');
        await policyPush(ctx, { dir: dirOf(values), file, note: str(values.note), draft: values.draft === true });
        return 0;
      }
      throw new CliError('Usage: riskbound policy test <file> ..., riskbound policy replay <file>, or riskbound policy push <file>', 2);
    }
    case 'verify': {
      const { values, positionals } = parse(rest, {
        'public-key': { type: 'string', multiple: true },
        seal: { type: 'string', multiple: true },
        'require-signed': { type: 'boolean' },
        json: { type: 'boolean' },
      });
      if (values.help) return help(ctx);
      const file = positionals[0];
      if (!file) throw new CliError('Usage: riskbound verify <export> [--public-key <pem>]', 2);
      noExtra(positionals, 1, 'riskbound verify <export>');
      const ok = verify(ctx, {
        dir: dirOf(values),
        file,
        publicKeys: strs(values['public-key']),
        seals: strs(values.seal),
        requireSigned: values['require-signed'] === true,
        json: values.json === true,
      });
      return ok ? 0 : 1;
    }
    default:
      throw new CliError(`Unknown command "${command}". See: riskbound --help`, 2);
  }
}

function help(ctx: Context): number {
  ctx.io.out(HELP);
  return 0;
}
