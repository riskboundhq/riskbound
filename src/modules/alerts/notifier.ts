import { eq } from 'drizzle-orm';
import { slackSettings, type AlertKind } from '../../db/schema';
import type { Db } from '../../db/types';
import type { SlackApi } from '../slack/slack-api';

export const ALERT_NOTIFIER = Symbol('ALERT_NOTIFIER');

// What a person is told when an alert is raised. It carries counts, codes
// and names, never the params or text of an action: a channel or an inbox
// is not where customer data belongs.
export interface RaisedAlert {
  tenantId: string;
  id: string;
  kind: AlertKind;
  // Empty for an alert about the whole organisation.
  agent: string;
  summary: string;
  detail: Record<string, unknown>;
  decisionId: string | null;
  raisedAt: Date;
}

// A port: tells a person that an alert was raised. It is called once for
// each alert, when it opens, and not again while it stays open. A failure
// to tell anyone never fails anything else: the alert is stored and shows
// in the dashboard either way.
export interface AlertNotifier {
  notify(alert: RaisedAlert): Promise<void>;
}

export const alertLine = (a: RaisedAlert) =>
  `Riskbound alert: ${a.summary}` + (a.agent ? ` Agent "${a.agent}".` : '');

export class LogAlertNotifier implements AlertNotifier {
  async notify(alert: RaisedAlert): Promise<void> {
    console.warn(`${alertLine(alert)} Alert id ${alert.id}.`);
  }
}

// Agent names are chosen by the customer and go into Slack markup.
function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Posts to the channel the organisation chose for its approval requests
// (docs/adr/0011). An organisation with no Slack settings gets nothing from
// this notifier.
export class SlackAlertNotifier implements AlertNotifier {
  constructor(
    private readonly db: Db,
    private readonly api: SlackApi,
  ) {}

  async notify(alert: RaisedAlert): Promise<void> {
    const [settings] = await this.db
      .select()
      .from(slackSettings)
      .where(eq(slackSettings.tenantId, alert.tenantId));
    if (!settings) return;
    const text = escapeSlack(alertLine(alert));
    await this.api.postMessage({
      channel: settings.channelId,
      text,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: `*${text}*` } },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: escapeSlack(
                `Alert ${alert.id}. It stays open until someone resolves it in the dashboard.`,
              ),
            },
          ],
        },
      ],
    });
  }
}

// Posts one line to a Slack incoming webhook set for the whole server.
export class SlackWebhookAlertNotifier implements AlertNotifier {
  constructor(
    private readonly webhookUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async notify(alert: RaisedAlert): Promise<void> {
    const res = await this.fetchImpl(this.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: alertLine(alert) }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Slack webhook returned ${res.status}`);
  }
}

// Posts the alert as JSON to a URL the operator of the server set
// (ALERT_WEBHOOK_URL), with a shared secret as a Bearer token. This is how
// alerts reach email, a pager or a ticket system: the receiver decides.
export class WebhookAlertNotifier implements AlertNotifier {
  constructor(
    private readonly url: string,
    private readonly secret: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async notify(alert: RaisedAlert): Promise<void> {
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.secret ? { authorization: `Bearer ${this.secret}` } : {}),
      },
      body: JSON.stringify({
        type: 'alert.raised',
        tenant_id: alert.tenantId,
        alert_id: alert.id,
        kind: alert.kind,
        agent: alert.agent || null,
        summary: alert.summary,
        detail: alert.detail,
        decision_id: alert.decisionId,
        raised_at: alert.raisedAt.toISOString(),
      }),
      // No redirects: the operator named this address and no other.
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Alert webhook returned ${res.status}`);
  }
}

// Tells every notifier. One that fails does not stop the others.
export class AllAlertNotifiers implements AlertNotifier {
  constructor(private readonly notifiers: AlertNotifier[]) {}

  async notify(alert: RaisedAlert): Promise<void> {
    await Promise.all(
      this.notifiers.map((n) =>
        n
          .notify(alert)
          .catch((err: unknown) =>
            console.warn('alert not delivered', err instanceof Error ? err.message : err),
          ),
      ),
    );
  }
}
