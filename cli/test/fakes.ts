import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context, RunOptions, RunResult } from '../src/context.ts';

// A Context with a fresh home folder, a recorded fake for docker and a
// scripted fake for fetch. Nothing touches Docker or the network.

export interface Call {
  cmd: string;
  args: string[];
  opts?: RunOptions;
}

export type DockerScript = (args: string[]) => Partial<RunResult> | undefined;

export interface FakeRoute {
  method: string;
  path: string;
  status: number;
  body?: unknown;
}

export interface Fake {
  ctx: Context;
  home: string;
  out: string[];
  err: string[];
  calls: Call[];
  requests: { method: string; path: string; body: unknown; auth: string | null }[];
  answers: (string | null)[];
}

export function fake(
  opts: { docker?: DockerScript; routes?: FakeRoute[]; env?: Record<string, string>; stdin?: string } = {},
): Fake {
  const home = mkdtempSync(join(tmpdir(), 'riskbound-cli-test-'));
  const out: string[] = [];
  const err: string[] = [];
  const calls: Call[] = [];
  const requests: Fake['requests'] = [];
  const answers: (string | null)[] = [];

  const ctx: Context = {
    io: {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      ask: async () => (answers.length ? answers.shift()! : null),
    },
    run: async (cmd, args, runOpts) => {
      calls.push({ cmd, args, opts: runOpts });
      const scripted = opts.docker?.(args);
      return { code: 0, stdout: '', stderr: '', ...scripted };
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({
        method,
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        auth: headers.authorization ?? null,
      });
      // A route that names a query answers only that query. One that names
      // none answers the path whatever the query.
      const route =
        opts.routes?.find((r) => r.method === method && r.path === url.pathname + url.search) ??
        opts.routes?.find((r) => r.method === method && r.path === url.pathname);
      if (!route) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      return new Response(route.body === undefined ? '' : JSON.stringify(route.body), { status: route.status });
    }) as typeof fetch,
    env: opts.env ?? {},
    cwd: home,
    home,
    version: '0.0.0-test',
    sleep: async () => {},
    readStdin: async () => opts.stdin ?? '',
    self: '/usr/local/bin/riskbound',
  };
  return { ctx, home, out, err, calls, requests, answers };
}

// The compose subcommand of a recorded docker call, after the global flags.
export function composeVerb(args: string[]): string[] {
  const f = args.indexOf('-f');
  let i = f + 2;
  while (args[i] === '--profile') i += 2;
  return args.slice(i);
}
