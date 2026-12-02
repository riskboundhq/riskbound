export const APPROVAL_NOTIFIER = Symbol('APPROVAL_NOTIFIER');

export interface ApprovalRequest {
  tenantId: string;
  approvalId: string;
  decisionId: string;
  agent: string;
  tool: string;
  params: Record<string, unknown>;
  reasons: string[];
  expiresAt: Date;
}

// A port: tells a person that an action is waiting. A failure to notify
// never fails the decision. The approval stays pending and visible in the API.
export interface ApprovalNotifier {
  notify(request: ApprovalRequest): Promise<void>;
}

const describe = (r: ApprovalRequest) =>
  `Approval needed: agent "${r.agent}" wants to run "${r.tool}" with ` +
  `${JSON.stringify(r.params)}. Rule: ${r.reasons.join(', ')}. ` +
  `Approval id ${r.approvalId}, expires ${r.expiresAt.toISOString()}.`;

export class LogNotifier implements ApprovalNotifier {
  async notify(request: ApprovalRequest): Promise<void> {
    console.warn(describe(request));
  }
}

// Posts to a Slack incoming webhook, with no buttons. Approve and reject go
// through the API. For buttons, see src/modules/slack (ADR 0011).
export class SlackWebhookNotifier implements ApprovalNotifier {
  constructor(
    private readonly webhookUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async notify(request: ApprovalRequest): Promise<void> {
    const res = await this.fetchImpl(this.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: describe(request) }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Slack webhook returned ${res.status}`);
  }
}
