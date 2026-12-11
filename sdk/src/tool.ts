import type { RiskboundError } from './errors';
import {
  RiskboundApprovalTimeoutError,
  RiskboundBlockedError,
  RiskboundUnavailableError,
} from './errors';
import type { GuardOptions, GuardResult } from './types';

// A tool for an agent framework that asks Riskbound first.
//
// Agent frameworks all take a tool as a function of its arguments: the
// `execute` of a Vercel AI SDK tool, the function given to LangChain's
// `tool()`, the `execute` of an OpenAI Agents SDK tool, a handler of an MCP
// server. `tool()` wraps that one function, so the same line fits each.
//
// When the action may not run, a tool must not throw into the framework's
// loop: the model should be told, so it can tell the person. So a refusal
// comes back as the tool's answer, in words. The action did not run.

export interface ToolOptions<A, R> extends GuardOptions {
  // What Riskbound is told about the call. The policy reads these. Left
  // out, the arguments are sent as they are.
  params?: (args: A) => Record<string, unknown>;
  // What the tool answers when the action did not run. Left out, a sentence
  // for the model that says why.
  onRefused?: (error: RiskboundError, args: A) => R | Promise<R>;
}

type Guarded = <T>(
  params: Record<string, unknown>,
  action: () => Promise<T> | T,
) => Promise<GuardResult<T, never>>;

// What the model is told when the action did not run.
export function refusalMessage(error: RiskboundError): string {
  if (error instanceof RiskboundBlockedError) {
    return `Riskbound did not let this action run (${error.reasons.join(', ')}). Nothing was done.`;
  }
  if (error instanceof RiskboundApprovalTimeoutError) {
    return 'Nobody answered the approval request in time, so this action was not run. Nothing was done.';
  }
  return 'Riskbound could not be reached, so this action was not run. Nothing was done.';
}

// The errors that mean "the action did not run, and that is an answer". A
// rejected request (a bad key, a missing agent) is a bug to fix, so it is
// thrown.
function refused(error: unknown): error is RiskboundError {
  return (
    error instanceof RiskboundBlockedError ||
    error instanceof RiskboundApprovalTimeoutError ||
    error instanceof RiskboundUnavailableError
  );
}

function asParams(args: unknown): Record<string, unknown> {
  return args !== null && typeof args === 'object' && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : { input: args };
}

export function guardTool<A, R, X extends unknown[]>(
  guarded: Guarded,
  options: Pick<ToolOptions<A, R>, 'params' | 'onRefused'>,
  run: (args: A, ...rest: X) => R | Promise<R>,
): (args: A, ...rest: X) => Promise<R | string> {
  return async (args: A, ...rest: X) => {
    try {
      const result = await guarded(
        options.params ? options.params(args) : asParams(args),
        () => run(args, ...rest),
      );
      return result.value;
    } catch (error) {
      if (!refused(error)) throw error;
      return options.onRefused ? options.onRefused(error, args) : refusalMessage(error);
    }
  };
}
