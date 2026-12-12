import {
  RiskboundApprovalTimeoutError,
  RiskboundBlockedError,
  RiskboundRequestError,
  RiskboundUnavailableError,
} from './errors';
import { createRun, type Run } from './run';
import { guardTool, type ToolOptions } from './tool';
import type {
  CallOptions,
  Decision,
  GuardOptions,
  GuardResult,
  ResultCheck,
  ResultCheckInput,
  RiskboundOptions,
  ToolsReport,
  ToolsStanding,
  IssuedPassport,
  PassportCheck,
  PassportRequest,
  RunOptions,
} from './types';

const DEFAULTS = {
  timeoutMs: 3000,
  pollIntervalMs: 2000,
  approvalTimeoutMs: 15 * 60 * 1000,
};

type Params = Record<string, unknown>;

export interface Riskbound {
  // Returns a function that asks Riskbound before running an action.
  guard(
    tool: string,
    options: GuardOptions,
  ): <T, D = never>(
    params: Params,
    action: () => Promise<T> | T,
    callOptions?: CallOptions<D>,
  ) => Promise<GuardResult<T, D>>;

  // Wraps the function of an agent framework's tool, so it asks Riskbound
  // before it runs. It fits anything that calls a tool with its arguments:
  // the Vercel AI SDK, LangChain, the OpenAI Agents SDK, an MCP handler.
  // When the action may not run, the wrapped tool answers with a sentence
  // for the model instead of throwing, or with what `onRefused` returns.
  tool<A, R, X extends unknown[] = []>(
    tool: string,
    options: ToolOptions<A, R>,
    run: (args: A, ...rest: X) => R | Promise<R>,
  ): (args: A, ...rest: X) => Promise<R | string>;

  // Starts a trace of one agent run: its steps, tied to the decisions made
  // in it. A trace is a record. It never changes what a guard decides.
  run(options: RunOptions): Run;

  // Asks whether what a tool sent back may reach the agent. Riskbound reads
  // the text for secrets, personal data and injected instructions, and your
  // rules for Action::"receive" decide. The SDK only carries the answer: on
  // `withhold`, do not hand the result to the model. It throws when
  // Riskbound cannot be reached, and then the result was not checked.
  checkResult(input: ResultCheckInput): Promise<ResultCheck>;

  // Tells Riskbound which tools an agent is offered, by a hash of each
  // definition, and returns each tool's standing and whether the
  // organisation accepts approved tools only. The gateway does this for you.
  // The SDK only carries the answer: where approved tools only is on, do
  // not offer or call a tool that is not approved.
  reportTools(input: ToolsReport): Promise<ToolsStanding>;

  // Asks Riskbound for a passport for an agent: a short signed statement of
  // who runs it and what stands behind it, to show at one place. An agent's
  // own key gets its own agent's passport.
  passport(input: PassportRequest): Promise<IssuedPassport>;

  // For the side that is shown a passport: asks Riskbound whether it is
  // genuine, in date, made for this place, and from an organisation this one
  // admits. The gateway does this for you. The SDK only carries the answer:
  // do not serve a passport that is not admitted.
  checkPassport(input: { passport: string; audience: string }): Promise<PassportCheck>;
}

// The SDK never decides anything. It asks the backend, then carries out the
// answer: run, wait for a person, dry run, or stop.
export function createRiskbound(options: RiskboundOptions): Riskbound {
  if (!options.apiKey) throw new Error('createRiskbound: apiKey is required');
  if (!options.baseUrl) throw new Error('createRiskbound: baseUrl is required');

  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
  const pollIntervalMs = options.approval?.pollIntervalMs ?? DEFAULTS.pollIntervalMs;
  const approvalTimeoutMs = options.approval?.timeoutMs ?? DEFAULTS.approvalTimeoutMs;
  const onError = options.onError ?? (() => undefined);
  const reportResult = options.reportResult ?? 'await';
  const via = options.via ?? 'sdk';
  if (via !== 'sdk' && via !== 'gateway') {
    throw new Error("createRiskbound: via must be 'sdk' or 'gateway'");
  }
  if (reportResult !== 'await' && reportResult !== 'background') {
    throw new Error("createRiskbound: reportResult must be 'await' or 'background'");
  }

  // One request to the backend. Network failures, timeouts and 5xx answers
  // mean "unavailable". A 4xx means the request is wrong.
  async function call<R>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<R> {
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new RiskboundUnavailableError('the request did not complete', err);
    }

    if (res.status >= 500) {
      throw new RiskboundUnavailableError(`the backend answered ${res.status}`);
    }
    const parsed: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new RiskboundRequestError(res.status, parsed);
    return parsed as R;
  }

  async function waitForApproval(decision: Decision): Promise<Decision> {
    const deadline = Date.now() + approvalTimeoutMs;
    let current = decision;
    while (current.status === 'pending_approval') {
      if (Date.now() >= deadline) throw new RiskboundApprovalTimeoutError(decision.id);
      await sleep(pollIntervalMs);
      current = await call<Decision>('GET', `/v1/decisions/${decision.id}`);
    }
    return current;
  }

  // The action already ran or failed, so a reporting problem must not change
  // what the caller sees. It is surfaced through onError instead.
  async function report(
    decisionId: string,
    status: 'executed' | 'failed',
    detail?: string,
  ) {
    const sending = (async () => {
      try {
        await call('POST', `/v1/decisions/${decisionId}/result`, { status, detail });
      } catch (err) {
        onError(err);
      }
    })();
    if (reportResult === 'await') return sending;
    // Nothing waits on a background report, so a throwing onError must not
    // become an unhandled rejection.
    sending.catch(() => undefined);
  }

  async function run<T>(decisionId: string, action: () => Promise<T> | T): Promise<T> {
    try {
      const value = await action();
      await report(decisionId, 'executed');
      return value;
    } catch (err) {
      await report(
        decisionId,
        'failed',
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }

  // One guarded call. `link` names the run and step it belongs to, when the
  // caller keeps a trace.
  function guard(
    tool: string,
    guardOptions: GuardOptions,
    link?: () => { runId: string; stepId: string },
  ) {
    if (!guardOptions.agent) throw new Error('guard: agent is required');
    const failMode = guardOptions.failMode ?? options.failMode ?? 'closed';

    return async function guarded<T, D = never>(
      params: Params,
      action: () => Promise<T> | T,
      callOptions: CallOptions<D> = {},
    ): Promise<GuardResult<T, D>> {
      const linked = link?.() ?? callOptions.trace;
      let decision: Decision;
      try {
        decision = await call<Decision>('POST', '/v1/decisions', {
          agent: guardOptions.agent,
          tool,
          params,
          dry_run_supported: typeof callOptions.dryRun === 'function',
          idempotency_key: callOptions.idempotencyKey,
          via,
          screen: callOptions.screen,
          exposure: guardOptions.exposes,
          run_id: linked?.runId,
          step_id: linked?.stepId,
          passport:
            typeof guardOptions.passport === 'function'
              ? guardOptions.passport()
              : guardOptions.passport,
        });
      } catch (err) {
        if (err instanceof RiskboundUnavailableError && failMode === 'open') {
          onError(err);
          return {
            ran: true,
            outcome: 'fail_open',
            decisionId: null,
            value: await action(),
          };
        }
        throw err;
      }

      switch (decision.outcome) {
        case 'allow':
          return {
            ran: true,
            outcome: 'allow',
            decisionId: decision.id,
            value: await run(decision.id, action),
          };

        case 'ask_human': {
          // Once a person has been asked, an unreachable backend never
          // falls back to running the action, whatever the fail mode.
          const resolved = await waitForApproval(decision);
          if (resolved.status !== 'approved') {
            throw new RiskboundBlockedError([`approval_${resolved.status}`], decision.id);
          }
          return {
            ran: true,
            outcome: 'ask_human',
            decisionId: decision.id,
            value: await run(decision.id, action),
          };
        }

        case 'dry_run': {
          if (!callOptions.dryRun) {
            throw new RiskboundBlockedError(['dry_run_unsupported'], decision.id);
          }
          return {
            ran: false,
            outcome: 'dry_run',
            decisionId: decision.id,
            value: await callOptions.dryRun(),
          };
        }

        default:
          throw new RiskboundBlockedError(decision.reasons, decision.id);
      }
    };
  }

  return {
    guard: (tool, guardOptions) => guard(tool, guardOptions),
    tool: (tool, { params, onRefused, ...guardOptions }, run) =>
      guardTool(guard(tool, guardOptions), { params, onRefused }, run),
    run: (runOptions) => createRun(runOptions, { call, guard, onError }),
    checkResult: (input) =>
      call<ResultCheck>('POST', '/v1/results/check', {
        agent: input.agent,
        tool: input.tool,
        ...(input.decisionId ? { decision_id: input.decisionId } : {}),
        text: input.text,
        ...(input.truncated ? { truncated: true } : {}),
      }),
    reportTools: (input) =>
      call<ToolsStanding>('POST', '/v1/tools/seen', {
        agent: input.agent,
        server: input.server,
        tools: input.tools,
      }),
    passport: (input) =>
      call<IssuedPassport>('POST', '/v1/passports', {
        agent: input.agent,
        audience: input.audience,
        ...(input.minutes ? { minutes: input.minutes } : {}),
      }),
    checkPassport: (input) =>
      call<PassportCheck>('POST', '/v1/passports/check', {
        passport: input.passport,
        audience: input.audience,
      }),
  };
}
