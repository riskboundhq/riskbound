import { eq, sql } from 'drizzle-orm';
import { alertSettings, slackSettings, type AlertKind } from '../../db/schema';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import type { RateLimiter } from '../limits/rate-limiter';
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

// Where the operator of a hosted service has its own notices sent: the same
// receiver that hears about new organisations and usage (docs/adr/0025).
export interface OperatorReceiver {
  url: string;
  secret: string;
  fetch: typeof fetch;
}

// The most alert emails one organisation is sent in a day. An organisation
// names its own addresses, and nothing checks that the people at them asked
// for this. The cap keeps a careless or hostile setting from turning the
// operator's mailbox into a way to flood someone.
export const ALERT_EMAILS_A_DAY = 30;

// On a hosted service, hands the alert to the operator's receiver together
// with the organisation's name and the addresses to tell, so the receiver
// can email the organisation. The addresses are the ones the organisation
// set, or else the one its invite was sent to. With the email turned off,
// or with no address at all, nothing is sent anywhere. The receiver gets
// the summary and the agent's name, never the alert's numbers, an action's
// params or its text.
export class OperatorMailAlertNotifier implements AlertNotifier {
  constructor(
    private readonly db: Db,
    private readonly receiver: OperatorReceiver,
    private readonly limiter: RateLimiter,
  ) {}

  async notify(alert: RaisedAlert): Promise<void> {
    const [settings] = await this.db
      .select({ enabled: alertSettings.emailEnabled, to: alertSettings.emailTo })
      .from(alertSettings)
      .where(eq(alertSettings.tenantId, alert.tenantId));
    if (settings && !settings.enabled) return;

    const [contact] = rowsOf<{ name: string | null; contact_email: string | null }>(
      await this.db.execute(
        sql`select name, contact_email from riskbound_tenant_contact(${alert.tenantId}::uuid)`,
      ),
    );
    const to = settings?.to.length
      ? settings.to
      : contact?.contact_email
        ? [contact.contact_email]
        : [];
    if (to.length === 0) return;

    const within = await this.limiter.hit(
      `alert-mail:${alert.tenantId}`,
      ALERT_EMAILS_A_DAY,
      86_400,
    );
    if (!within) {
      console.warn(
        `alert email not sent: over ${ALERT_EMAILS_A_DAY} a day for one tenant`,
      );
      return;
    }

    const res = await this.receiver.fetch(this.receiver.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.receiver.secret}`,
      },
      body: JSON.stringify({
        type: 'alert.raised',
        tenant_id: alert.tenantId,
        name: contact?.name ?? null,
        to,
        // For a receiver that reads one address.
        contact_email: to[0],
        alert_id: alert.id,
        kind: alert.kind,
        agent: alert.agent || null,
        summary: alert.summary,
        raised_at: alert.raisedAt.toISOString(),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Operator receiver returned ${res.status}`);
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
