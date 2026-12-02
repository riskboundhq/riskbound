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
};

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
