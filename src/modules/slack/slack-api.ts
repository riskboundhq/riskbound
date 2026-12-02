// A port for the two Slack calls Riskbound makes: post a message, and answer
// a button press through its response_url. Tests use a recording fake.

export const SLACK_API = Symbol('SLACK_API');

export interface SlackMessage {
  channel: string;
  // Shown in notifications and by clients that cannot show blocks.
  text: string;
  blocks: unknown[];
}

export interface SlackResponse {
  text: string;
  // True replaces the message that held the buttons, so they cannot be
  // pressed again. False sends a note only the presser sees.
  replaceOriginal: boolean;
}

export interface SlackApi {
  postMessage(message: SlackMessage): Promise<void>;
  respond(responseUrl: string, response: SlackResponse): Promise<void>;
}

// Slack only ever hands out response URLs on this host. Anything else is
// refused, so a forged URL cannot make the server call elsewhere.
const RESPONSE_URL_PREFIX = 'https://hooks.slack.com/';

export class FetchSlackApi implements SlackApi {
  constructor(
    private readonly botToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async postMessage(message: SlackMessage): Promise<void> {
    const res = await this.fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.botToken}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
    } | null;
    if (!res.ok || !body?.ok) {
      throw new Error(`Slack chat.postMessage failed: ${body?.error ?? res.status}`);
    }
  }

  async respond(responseUrl: string, response: SlackResponse): Promise<void> {
    if (!responseUrl.startsWith(RESPONSE_URL_PREFIX)) {
      throw new Error('Refused a Slack response URL that is not on hooks.slack.com');
    }
    const res = await this.fetchImpl(responseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        text: response.text,
        replace_original: response.replaceOriginal,
        response_type: 'ephemeral',
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Slack response_url returned ${res.status}`);
  }
}
