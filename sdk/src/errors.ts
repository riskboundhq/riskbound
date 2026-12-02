export class RiskboundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

// Policy, a limit, a stop control or a person said no. The action did not run.
export class RiskboundBlockedError extends RiskboundError {
  constructor(
    readonly reasons: string[],
    readonly decisionId: string | null,
  ) {
    super(`Action blocked by Riskbound: ${reasons.join(', ')}`);
  }
}

// Riskbound could not be reached and the guard fails closed. The action did
// not run.
export class RiskboundUnavailableError extends RiskboundError {
  constructor(message: string, cause?: unknown) {
    super(`Riskbound is unavailable, so the action was not run: ${message}`);
    if (cause !== undefined) this.cause = cause;
  }
}

// Nobody answered the approval in time. The action did not run.
export class RiskboundApprovalTimeoutError extends RiskboundError {
  constructor(readonly decisionId: string) {
    super('No one answered the approval request in time, so the action was not run');
  }
}

// The request itself is wrong: a bad key, a missing agent name, bad params.
// Never treated as "unavailable", so fail-open does not apply.
export class RiskboundRequestError extends RiskboundError {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`Riskbound rejected the request (${status}): ${describe(body)}`);
  }
}

function describe(body: unknown): string {
  if (body && typeof body === 'object' && 'message' in body) {
    return String((body as { message: unknown }).message);
  }
  return typeof body === 'string' ? body : 'no details';
}
