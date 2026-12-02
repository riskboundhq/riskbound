// Where SSO client secrets come from. Never the database and never git: a
// tenant's settings only name the secret (docs/adr/0016). A port, so a
// secrets manager can replace the environment later.

export const SSO_SECRETS = Symbol('SSO_SECRETS');

export interface SsoSecretStore {
  get(name: string): Promise<string | null>;
}

// SSO_CLIENT_SECRETS, a JSON object of name to secret, for example
// {"acme":"..."}. Written to .env by the deploy from a GitHub secret.
export class EnvSsoSecretStore implements SsoSecretStore {
  private readonly secrets: Map<string, string>;

  constructor(json: string | undefined) {
    this.secrets = new Map();
    if (!json) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      // The value is a secret, so the error does not quote it.
      throw new Error('SSO_CLIENT_SECRETS is not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('SSO_CLIENT_SECRETS must be a JSON object of name to secret');
    }
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value !== 'string' || !value) {
        throw new Error(
          `SSO_CLIENT_SECRETS: the secret "${name}" must be a non-empty string`,
        );
      }
      this.secrets.set(name, value);
    }
  }

  async get(name: string): Promise<string | null> {
    return this.secrets.get(name) ?? null;
  }
}
