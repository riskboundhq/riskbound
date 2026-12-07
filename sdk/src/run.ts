import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  CallOptions,
  GuardOptions,
  GuardResult,
  RunOptions,
  StepAttributes,
  StepHandle,
  StepKind,
} from './types';

// A trace of one agent run. See docs/adr/0029 in the Riskbound repository.
//
// A trace is a record, never an input. Steps are sent in the background and
// a failure to send them is reported through onError and otherwise ignored:
// it never delays, changes or blocks a guarded action.

type Params = Record<string, unknown>;

// Steps are sent when this many are waiting, and when the run ends.
const FLUSH_AT = 50;
// Steps kept while Riskbound cannot be reached. Older ones are dropped.
const MAX_WAITING = 1000;
// The most of one text that is sent, in characters. A longer text is cut
// short. Its length and hash are always those of the whole text.
const MAX_TEXT_CHARS = 16_000;
// The most text in one request, so a request stays well under the API's
// size limit.
const MAX_TEXT_PER_REQUEST = 200_000;

interface WireStep {
  id: string;
  parent_id: string | null;
  seq: number;
  kind: StepKind;
  name: string;
  status: 'ok' | 'error';
  started_at: string;
  ended_at: string;
  attrs: StepAttributes;
  io: { name: string; chars: number; sha256: string; text?: string }[];
}

export interface RunEnd {
  // The SHA-256 Riskbound sealed the run with, or null if the run could not
  // be closed, for example because Riskbound was unreachable.
  digest: string | null;
}

export interface Run {
  readonly id: string;
  // Records one step: runs `fn`, times it, and notes whether it threw.
  step<T>(
    kind: StepKind,
    name: string,
    fn: (step: StepHandle) => Promise<T> | T,
  ): Promise<T>;
  // A guard whose decisions carry this run, and whose calls are recorded as
  // tool steps. It decides exactly as an ordinary guard does.
  guard(
    tool: string,
    options?: Omit<GuardOptions, 'agent'>,
  ): <T, D = never>(
    params: Params,
    action: () => Promise<T> | T,
    callOptions?: CallOptions<D>,
  ) => Promise<GuardResult<T, D>>;
  // Sends the steps that are waiting. Never throws.
  flush(): Promise<void>;
  // Sends what is left and closes the run. Never throws.
  end(status?: 'ok' | 'error'): Promise<RunEnd>;
}

export interface RunDeps {
  call: <R>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<R>;
  guard: (
    tool: string,
    options: GuardOptions,
    link?: () => { runId: string; stepId: string },
  ) => <T, D = never>(
    params: Params,
    action: () => Promise<T> | T,
    callOptions?: CallOptions<D>,
  ) => Promise<GuardResult<T, D>>;
  onError: (error: unknown) => void;
}

const newStepId = () => randomBytes(8).toString('hex');

// The length in characters, counting each Unicode code point once, so every
// SDK gives the same number for the same text. `text.length` would count an
// emoji twice.
function countCharacters(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    // The second half of a surrogate pair is part of the character before it.
    const unit = text.charCodeAt(i);
    if (unit < 0xdc00 || unit > 0xdfff) n++;
  }
  return n;
}

// The first `max` characters of a text, never cutting one in half.
function firstCharacters(text: string, max: number): string {
  if (text.length <= max) return text;
  let n = 0;
  let i = 0;
  while (i < text.length && n < max) {
    const unit = text.charCodeAt(i);
    i += unit >= 0xd800 && unit <= 0xdbff ? 2 : 1;
    n++;
  }
  return text.slice(0, i);
}

// Splits steps into requests of at most 100 steps and a bounded amount of
// text each, keeping their order.
function split(steps: WireStep[]): WireStep[][] {
  const requests: WireStep[][] = [];
  let current: WireStep[] = [];
  let text = 0;
  for (const step of steps) {
    const size = step.io.reduce((n, t) => n + (t.text?.length ?? 0), 0);
    if (
      current.length > 0 &&
      (current.length >= 100 || text + size > MAX_TEXT_PER_REQUEST)
    ) {
      requests.push(current);
      current = [];
      text = 0;
    }
    current.push(step);
    text += size;
  }
  if (current.length > 0) requests.push(current);
  return requests;
}

export function createRun(options: RunOptions, deps: RunDeps): Run {
  if (!options.agent) throw new Error('run: agent is required');
  const id = options.id ?? randomUUID();
  const content = options.content ?? 'none';
  if (content !== 'none' && content !== 'screen' && content !== 'store') {
    throw new Error("run: content must be 'none', 'screen' or 'store'");
  }
  const startedAt = new Date().toISOString();
  let seq = 0;
  let waiting: WireStep[] = [];
  let sending: Promise<void> = Promise.resolve();
  let ended: Promise<RunEnd> | null = null;

  const header = () => ({
    id,
    agent: options.agent,
    name: options.name ?? null,
    started_at: startedAt,
  });

  // One request at a time, so steps arrive in the order they were made.
  function send(end?: 'ok' | 'error'): Promise<string | null> {
    const batch = waiting;
    waiting = [];
    const result = sending.then(async () => {
      let digest: string | null = null;
      try {
        const requests = split(batch);
        if (requests.length === 0 && end) requests.push([]);
        for (const [i, steps] of requests.entries()) {
          const last = i === requests.length - 1;
          const res = await deps.call<{ run: { digest: string | null } }>(
            'POST',
            '/v1/runs/steps',
            {
              run: header(),
              steps,
              end: end && last ? { status: end } : undefined,
              content: content === 'none' ? undefined : content,
            },
          );
          digest = res?.run?.digest ?? null;
        }
      } catch (err) {
        deps.onError(err);
      }
      return digest;
    });
    sending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function record(step: WireStep) {
    if (ended) return;
    waiting.push(step);
    if (waiting.length > MAX_WAITING) waiting.shift();
    if (waiting.length >= FLUSH_AT) void send();
  }

  async function runStep<T>(
    parentId: string | null,
    kind: StepKind,
    name: string,
    fn: (step: StepHandle) => Promise<T> | T,
    stepId: string = newStepId(),
  ): Promise<T> {
    const mySeq = ++seq;
    const started = new Date();
    const attrs: StepAttributes = {};
    const io: WireStep['io'] = [];
    const handle: StepHandle = {
      id: stepId,
      set: (more) => void Object.assign(attrs, more),
      io: (texts) => {
        for (const [textName, text] of Object.entries(texts)) {
          io.push({
            name: textName,
            chars: countCharacters(text),
            sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
            ...(content === 'none'
              ? {}
              : { text: firstCharacters(text, MAX_TEXT_CHARS) }),
          });
        }
      },
      step: (k, n, f) => runStep(stepId, k, n, f),
    };
    const finish = (status: 'ok' | 'error') =>
      record({
        id: stepId,
        parent_id: parentId,
        seq: mySeq,
        kind,
        name,
        status,
        started_at: started.toISOString(),
        ended_at: new Date().toISOString(),
        attrs,
        io,
      });
    try {
      const value = await fn(handle);
      finish('ok');
      return value;
    } catch (err) {
      if (attrs.error_type === undefined && err instanceof Error) {
        attrs.error_type = err.name;
      }
      finish('error');
      throw err;
    }
  }

  return {
    id,
    step: (kind, name, fn) => runStep(null, kind, name, fn),

    guard(tool, guardOptions = {}) {
      return function traced<T, D = never>(
        params: Params,
        action: () => Promise<T> | T,
        callOptions?: CallOptions<D>,
      ) {
        const stepId = newStepId();
        const guarded = deps.guard(
          tool,
          { ...guardOptions, agent: options.agent },
          () => ({
            runId: id,
            stepId,
          }),
        );
        return runStep(
          null,
          'tool',
          tool,
          (step) => {
            step.set({ tool });
            return guarded(params, action, callOptions);
          },
          stepId,
        );
      };
    },

    async flush() {
      await send();
    },

    end(status = 'ok') {
      ended ??= send(status).then((digest) => ({ digest }));
      return ended;
    },
  };
}
