// Errors the core logic throws. The HTTP layer maps them to status codes,
// so services never import anything from the web framework.
export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotFoundError extends DomainError {
  constructor(what: string) {
    super('not_found', `${what} not found`, 404);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string) {
    super('conflict', message, 409);
  }
}

// The caller could not be authenticated, for example a bad request
// signature from Slack.
export class UnauthenticatedError extends DomainError {
  constructor(message: string) {
    super('unauthenticated', message, 401);
  }
}

export class InvalidInputError extends DomainError {
  constructor(message: string) {
    super('invalid_input', message, 400);
  }
}

// The evidence for an action could not be written, so the action is not
// recorded and must not run. 503 so the SDK treats it as a refusal.
export class EvidenceUnavailableError extends DomainError {
  constructor(message = 'The evidence log could not sign this event') {
    super('evidence_unavailable', message, 503);
  }
}

// The caller is known but may not do this, for example a gateway key acting
// for an agent it is not bound to.
export class ForbiddenError extends DomainError {
  constructor(code: string, message: string) {
    super(code, message, 403);
  }
}

// A system we depend on did not answer as it should, so nothing was done.
export class UpstreamError extends DomainError {
  constructor(message: string) {
    super('upstream_failed', message, 502);
  }
}
