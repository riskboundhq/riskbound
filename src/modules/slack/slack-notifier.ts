import { eq } from 'drizzle-orm';
import { slackSettings } from '../../db/schema';
import type { Db } from '../../db/types';
import type { ApprovalNotifier, ApprovalRequest } from '../approvals/notifier';
import type { SlackApi } from './slack-api';

export const APPROVE_ACTION = 'riskbound_approve';
export const DENY_ACTION = 'riskbound_deny';

// What a button carries back. Slack signs the whole press, so these values
// come back as we sent them; they are still checked as untrusted input.
export interface ButtonValue {
  tenant_id: string;
  approval_id: string;
}

// Agent-supplied text goes into Slack markup. Escaping &, < and > stops a
// param like "<!channel>" from pinging a channel or forming a link.
function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function approvalMessage(r: ApprovalRequest, channel: string) {
  const value = JSON.stringify({
    tenant_id: r.tenantId,
    approval_id: r.approvalId,
  } satisfies ButtonValue);
  const params = escapeSlack(JSON.stringify(r.params));
  const text = escapeSlack(
    `Approval needed: agent "${r.agent}" wants to run "${r.tool}".`,
  );
  const expires = Math.floor(r.expiresAt.getTime() / 1000);
  return {
    channel,
    text,
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${text}*\n\`\`\`${params}\`\`\`` },
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text:
              escapeSlack(`Rule: ${r.reasons.join(', ')}. Approval ${r.approvalId}.`) +
              ` Expires <!date^${expires}^{date_short_pretty} {time}|${r.expiresAt.toISOString()}>.`,
          },
        ],
      },
      {
        type: 'actions',
        block_id: 'riskbound_approval',
        elements: [
          {
            type: 'button',
            action_id: APPROVE_ACTION,
            style: 'primary',
            text: { type: 'plain_text', text: 'Approve' },
            value,
          },
          {
            type: 'button',
            action_id: DENY_ACTION,
            style: 'danger',
            text: { type: 'plain_text', text: 'Deny' },
            value,
          },
        ],
      },
    ],
  };
}

// Posts approval requests with Approve and Deny buttons to the tenant's
// Slack channel. A tenant with no Slack settings gets the fallback notifier
// instead (a webhook or the log). See docs/adr/0011.
export class SlackInteractiveNotifier implements ApprovalNotifier {
  constructor(
    private readonly db: Db,
    private readonly api: SlackApi,
    private readonly fallback: ApprovalNotifier,
  ) {}

  async notify(request: ApprovalRequest): Promise<void> {
    const [settings] = await this.db
      .select()
      .from(slackSettings)
      .where(eq(slackSettings.tenantId, request.tenantId));
    if (!settings) return this.fallback.notify(request);
    await this.api.postMessage(approvalMessage(request, settings.channelId));
  }
}
