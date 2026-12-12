import { z } from 'zod';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(8000),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1).optional(),
    SLACK_WEBHOOK_URL: z
      .string()
      .url()
      .optional()
      .or(z.literal('').transform(() => undefined)),
    APPROVAL_TTL_SECONDS: z.coerce.number().int().min(30).default(900),
    // self_host: one organisation runs its own copy. On first start with no
    // tenant, the API makes one tenant and one admin key and prints the key
    // once. multi_tenant (the default) makes nothing. See docs/adr/0017.
    RISKBOUND_MODE: z.enum(['multi_tenant', 'self_host']).default('multi_tenant'),
    // The early-access waitlist endpoint for a hosted Riskbound's website
    // (docs/adr/0022). Off by default: it takes signups without a key.
    WAITLIST: z
      .enum(['on', 'off'])
      .default('off')
      .transform((v) => v === 'on'),
    // The key of the person who runs a hosted Riskbound: it reads the
    // waitlist and makes invites (docs/adr/0023). Without it, and without
    // WAITLIST=on, those routes are not there.
    // A hosted service's monthly allowance of checked actions for each
    // tenant (docs/adr/0024). Unset means no limit, which is right for a
    // self-hosted install.
    CLOUD_FREE_ACTIONS: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    // Where to send a usage alert when a tenant nears or reaches its
    // allowance (docs/adr/0025). Called with the operator key as a bearer
    // token. Unset means no alerts.
    // Where an alert is posted as JSON when it is raised (docs/adr/0030),
    // with ALERT_WEBHOOK_SECRET as a bearer token if set. Unset means alerts
    // go to Slack when it is set up, and always show in the dashboard.
    ALERT_WEBHOOK_URL: z
      .string()
      .url()
      .optional()
      .or(z.literal('').transform(() => undefined)),
    ALERT_WEBHOOK_SECRET: z
      .string()
      .min(16)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    USAGE_ALERT_WEBHOOK_URL: z
      .string()
      .url()
      .optional()
      .or(z.literal('').transform(() => undefined)),
    RISKBOUND_OPERATOR_KEY: z
      .string()
      .min(32)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    // The name of the tenant self-host mode makes. Only read on first run.
    RISKBOUND_TENANT_NAME: z.string().trim().min(1).max(200).default('Self-hosted'),
    // Who signs evidence events. See docs/adr/0007.
    // How long the steps of a closed run are kept, in days. After that
    // they are deleted and the run's seal stays in the evidence log. 0
    // keeps them for ever (docs/adr/0029).
    TRACE_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(90),
    EVIDENCE_SIGNER: z.enum(['none', 'local', 'kms']).default('none'),
    // For the local signer: an Ed25519 private key, PEM or base64 PKCS#8 DER.
    EVIDENCE_SIGNING_KEY: z.string().min(1).optional(),
    // For the KMS signer: key id, ARN or alias of an asymmetric signing key.
    EVIDENCE_KMS_KEY_ID: z.string().min(1).optional(),
    AWS_REGION: z.string().min(1).optional(),

    // ---- Evidence sealing and telemetry (Phase 3).
    //
    // Where sealed evidence goes: an S3 bucket with Object Lock, a local
    // directory, or nowhere. Optional in every environment. With "none",
    // verify reports every event as unsealed. See docs/adr/0009.
    EVIDENCE_SEALER: z.enum(['none', 'local', 's3']).default('none'),
    // The evidence bucket. Must have Object Lock (and so versioning) on.
    EVIDENCE_BUCKET: z.string().min(1).optional(),
    EVIDENCE_SEAL_PREFIX: z.string().default('evidence/'),
    // For the local store.
    EVIDENCE_SEAL_DIR: z.string().min(1).default('.evidence-seals'),
    // Compliance-mode retention for each sealed object. 2557 days is seven
    // years with two leap days.
    EVIDENCE_SEAL_RETENTION_DAYS: z.coerce.number().int().min(1).default(2557),
    // How often to seal. 0 turns the schedule off; an admin can still seal
    // on demand.
    EVIDENCE_SEAL_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(300),
    EVIDENCE_SEAL_MAX_EVENTS: z.coerce.number().int().min(1).max(100_000).default(10_000),
    // For an S3-compatible store that is not AWS, such as MinIO, or another
    // provider with Object Lock.
    EVIDENCE_S3_ENDPOINT: z.string().url().optional(),
    EVIDENCE_S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Decision spans are created through the OpenTelemetry API and go
    // nowhere unless this is "otlp". The OTLP exporter reads the standard
    // OTEL_EXPORTER_OTLP_* variables.
    OTEL_TRACES_EXPORTER: z.enum(['none', 'otlp']).default('none'),

    // ---- Slack approval buttons. Off unless both are set. See docs/adr/0011.
    // The bot token posts approval requests; the signing secret checks that
    // a button press really came from Slack.
    SLACK_BOT_TOKEN: z
      .string()
      .min(1)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    SLACK_SIGNING_SECRET: z
      .string()
      .min(1)
      .optional()
      .or(z.literal('').transform(() => undefined)),

    // ---- People sign in with passkeys. See docs/adr/0040.
    // The address people open the dashboard at, for example
    // https://app.example.com. A passkey belongs to this address and works
    // nowhere else. Without it, nobody can add a passkey or sign in with one.
    // The cover programme (docs/adr/0052). Off unless it is switched on
    // AND a provider, a yearly cap and the address of the terms are all
    // given. Who the provider is, and whether it may give this cover, is
    // for the operator and its lawyers: the server checks none of it.
    COVER_PROGRAMME: z
      .enum(['on', 'off'])
      .default('off')
      .transform((v) => v === 'on'),
    COVER_PROGRAMME_PROVIDER: z
      .string()
      .trim()
      .min(2)
      .max(200)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    COVER_PROGRAMME_CAP_MINOR: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    COVER_PROGRAMME_CURRENCY: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .default('USD'),
    COVER_PROGRAMME_TERMS_VERSION: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,40}$/)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    COVER_PROGRAMME_TERMS_URL: z
      .string()
      .url()
      .startsWith('https://')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    // Billing through Stripe on a hosted Riskbound (docs/adr/0051). All
    // three must be set, or billing is off: nobody can add a way to pay,
    // and the allowance refuses as before. The price is made in Stripe, as
    // a metered price on a meter whose event name is STRIPE_METER_EVENT.
    STRIPE_SECRET_KEY: z
      .string()
      .regex(/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .regex(/^whsec_[A-Za-z0-9]+$/)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    STRIPE_PRICE_ID: z
      .string()
      .regex(/^price_[A-Za-z0-9]+$/)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    STRIPE_METER_EVENT: z
      .string()
      .regex(/^[a-z0-9_]{1,100}$/)
      .default('checked_actions'),
    DASHBOARD_URL: z
      .string()
      .url()
      .optional()
      .or(z.literal('').transform(() => undefined)),

    // ---- SSO for the dashboard. See docs/adr/0016.
    // Client secrets as a JSON object of name to secret. Tenants' SSO
    // settings name a secret here; the secret is never stored elsewhere.
    SSO_CLIENT_SECRETS: z
      .string()
      .min(1)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    // The dashboard callback URLs, comma-separated, that sign-in may return
    // to, for example https://app.example.com/login/sso/callback. Without
    // one, SSO sign-in is refused.
    SSO_REDIRECT_URIS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().url())),
  })
  .superRefine((env, ctx) => {
    // In-memory rate limits are per process, so they do not hold once there
    // is more than one instance.
    if (env.NODE_ENV === 'production' && !env.REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_URL'],
        message: 'REDIS_URL is required in production',
      });
    }
    // Unsigned evidence is not evidence an outside party can rely on. A local
    // key is allowed: production runs on one server with the key in its .env
    // until a KMS key is worth the setup (docs/adr/0008).
    if (env.NODE_ENV === 'production' && env.EVIDENCE_SIGNER === 'none') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EVIDENCE_SIGNER'],
        message: 'EVIDENCE_SIGNER must be "local" or "kms" in production',
      });
    }
    if (env.EVIDENCE_SIGNER === 'local' && !env.EVIDENCE_SIGNING_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EVIDENCE_SIGNING_KEY'],
        message: 'EVIDENCE_SIGNING_KEY is required when EVIDENCE_SIGNER is "local"',
      });
    }
    if (env.EVIDENCE_SIGNER === 'kms' && !env.EVIDENCE_KMS_KEY_ID) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EVIDENCE_KMS_KEY_ID'],
        message: 'EVIDENCE_KMS_KEY_ID is required when EVIDENCE_SIGNER is "kms"',
      });
    }
  })
  // Slack buttons need both halves: without the secret, presses cannot be
  // checked; without the token, nothing can be posted.
  .superRefine((env, ctx) => {
    if (Boolean(env.SLACK_BOT_TOKEN) !== Boolean(env.SLACK_SIGNING_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [env.SLACK_BOT_TOKEN ? 'SLACK_SIGNING_SECRET' : 'SLACK_BOT_TOKEN'],
        message: 'Set both SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET, or neither',
      });
    }
  })
  // SSO: in production, people come back to the dashboard over https only.
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const uri of env.SSO_REDIRECT_URIS) {
      if (!uri.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SSO_REDIRECT_URIS'],
          message: `${uri} must use https in production`,
        });
      }
    }
  })
  // Evidence sealing. See docs/adr/0009.
  .superRefine((env, ctx) => {
    if (env.EVIDENCE_SEALER === 's3' && !env.EVIDENCE_BUCKET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EVIDENCE_BUCKET'],
        message: 'EVIDENCE_BUCKET is required when EVIDENCE_SEALER is "s3"',
      });
    }
  });

export type Env = z.infer<typeof schema>;

export const ENV = Symbol('ENV');

// Parsed once at boot. A bad value stops the process with a clear message
// instead of failing later on the first request.
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join('\n')}`);
  }
  return parsed.data;
}
