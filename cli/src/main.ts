import { homedir } from 'node:os';
import { runCli } from './cli.ts';
import { CliError, realIo, realRunner, type Context } from './context.ts';

declare const __RISKBOUND_CLI_VERSION__: string;

const ctx: Context = {
  io: realIo,
  run: realRunner,
  fetch: globalThis.fetch,
  env: process.env,
  cwd: process.cwd(),
  home: process.env.HOME || homedir(),
  version: __RISKBOUND_CLI_VERSION__,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  },
  self: selfCommand(),
};

// A standalone binary runs as itself; the npm package runs as node plus the
// bundled script. Quoted, since either path may have spaces.
function selfCommand(): string {
  const script = process.argv[1] ?? '';
  return script.endsWith('.mjs') || script.endsWith('.ts')
    ? `"${process.execPath}" "${script}"`
    : `"${process.execPath}"`;
}

runCli(process.argv.slice(2), ctx).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    if (err instanceof CliError) {
      process.stderr.write(`riskbound: ${err.message}\n`);
      process.exitCode = err.exitCode;
    } else {
      process.stderr.write(`riskbound: unexpected error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exitCode = 1;
    }
  },
);
