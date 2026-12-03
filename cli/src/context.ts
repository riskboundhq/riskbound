import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

// Everything a command touches outside its own arguments. Tests pass fakes.

// A failure the user can act on. The message is printed as it is, with no
// stack trace, and the process exits with the code.
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  // Show the command's output to the user as it runs, instead of capturing it.
  inherit?: boolean;
  cwd?: string;
  env?: Record<string, string>;
}

// Runs a program. A program that is not installed gives code 127.
export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

export interface Io {
  out(line: string): void;
  err(line: string): void;
  // Asks a question and returns the answer. Null when there is no terminal
  // to ask on.
  ask(question: string): Promise<string | null>;
}

export interface Context {
  io: Io;
  run: Runner;
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  cwd: string;
  home: string;
  version: string;
  sleep(ms: number): Promise<void>;
  // Everything on standard input, for `hook`, which Claude Code feeds JSON.
  readStdin(): Promise<string>;
  // The command that runs this CLI, written into Claude Code's settings by
  // `hook install`: the binary itself, or node and the bundled script.
  self: string;
}

export const realRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e: NodeJS.ErrnoException) =>
      resolve({ code: e.code === 'ENOENT' ? 127 : 1, stdout, stderr: stderr || e.message }),
    );
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

export const realIo: Io = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  async ask(question) {
    if (!process.stdin.isTTY) return null;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  },
};
