import {
  Module,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type Provider,
  Inject,
} from '@nestjs/common';
import Redis from 'ioredis';
import type { Pool } from 'pg';
import { CLOCK, systemClock, type Clock } from './common/clock';
import { ENV, loadEnv, type Env } from './config/env';
import { createDb, createPool } from './db/connection';
import { createFirstTenant, firstRunBanner } from './db/create-tenant';
import { rowSecurityProblem } from './db/row-security-check';
import { runInRequestScope } from './db/tenant-scope';
import { DB, type Db } from './db/types';
import {
  EDITION,
  editionInfo,
  enterpriseConfigError,
  type EnterpriseEdition,
} from './edition/edition';
import {
  EditionController,
  EnterpriseOnlyController,
} from './edition/edition.controller';
import { AlertsController } from './modules/alerts/alerts.controller';
import { ALERTS, AlertsService } from './modules/alerts/alerts.service';
import {
  ALERT_NOTIFIER,
  AllAlertNotifiers,
  LogAlertNotifier,
  SlackAlertNotifier,
  SlackWebhookAlertNotifier,
  OperatorMailAlertNotifier,
  WebhookAlertNotifier,
  type AlertNotifier,
} from './modules/alerts/notifier';
import { AgentsController } from './modules/agents/agents.controller';
import { AGENTS, AgentsService } from './modules/agents/agents.service';
import { ApprovalsController } from './modules/approvals/approvals.controller';
import { APPROVALS, ApprovalsService } from './modules/approvals/approvals.service';
import {
  APPROVAL_NOTIFIER,
  LogNotifier,
  SlackWebhookNotifier,
  type ApprovalNotifier,
} from './modules/approvals/notifier';
import {
  AllApprovalNotifiers,
  APPROVAL_EMAIL,
  ApprovalEmailSettings,
  InBackground,
  OperatorMailApprovalNotifier,
} from './modules/approvals/approval-email';
import { ApiKeyGuard } from './modules/auth/api-key.guard';
import {
  AuthController,
  GatewayKeysController,
  KeysController,
} from './modules/auth/auth.controller';
import { API_KEYS, ApiKeysService } from './modules/auth/api-keys.service';
import {
  DASHBOARD_SSO,
  NoDashboardSso,
  SIGN_IN_RULE,
  type DashboardSso,
  type SignInRule,
} from './modules/auth/dashboard-sso';
import {
  PeopleController,
  PeopleSignInController,
} from './modules/people/people.controller';
import { FeedController } from './modules/feed/feed.controller';
import { FEED, FeedService } from './modules/feed/feed.service';
import {
  BenchmarkController,
  LossesController,
} from './modules/losses/losses.controller';
import { LOSSES, LossesService } from './modules/losses/losses.service';
import { PassportController } from './modules/passport/passport.controller';
import { PASSPORTS, PassportService } from './modules/passport/passport.service';
import { PEOPLE, PeopleService } from './modules/people/people.service';
import {
  RequiredController,
  RequirementsController,
} from './modules/requirements/requirements.controller';
import {
  REQUIREMENTS,
  RequirementsService,
} from './modules/requirements/requirements.service';
import { GATEWAY_KEYS, GatewayKeysService } from './modules/auth/gateway-keys.service';
import { KEYS, KeysService } from './modules/auth/keys.service';
import { DecisionsController } from './modules/decisions/decisions.controller';
import { BEHAVIOUR, BehaviourService } from './modules/behaviour/behaviour.service';
import { DECISIONS, DecisionsService } from './modules/decisions/decisions.service';
import {
  CertificationController,
  CertifiedController,
} from './modules/certification/certification.controller';
import {
  CERTIFICATION,
  CertificationService,
} from './modules/certification/certification.service';
import { ExposureController } from './modules/exposure/exposure.controller';
import {
  BillingController,
  BillingWebhookController,
} from './modules/billing/billing.controller';
import { BILLING, BillingService } from './modules/billing/billing.service';
import { IncidentsController } from './modules/incidents/incidents.controller';
import {
  ProgrammeController,
  ProgrammeOperatorController,
} from './modules/programme/programme.controller';
import { PROGRAMME, ProgrammeService } from './modules/programme/programme.service';
import { INCIDENTS, IncidentsService } from './modules/incidents/incidents.service';
import { TOOL_EXPOSURE, ToolExposureService } from './modules/exposure/exposure.service';
import { EVENT_LOG, EventLog } from './modules/decisions/event-log';
import { EvidenceController } from './modules/evidence/evidence.controller';
import { EVIDENCE, EvidenceService } from './modules/evidence/evidence.service';
import {
  createSigner,
  KMS_SIGNER,
  type KmsSignerFactory,
} from './modules/evidence/create-signer';
import { EVIDENCE_SEALING, type EvidenceSealing } from './modules/evidence/sealing';
import { EVENT_SIGNER, type EventSigner } from './modules/evidence/signer';
import { SIGNING_KEYS, SigningKeyStore } from './modules/evidence/signing-keys';
import { HealthController } from './modules/health/health.controller';
import {
  InMemoryRateLimiter,
  RATE_LIMITER,
  RedisRateLimiter,
  type RateLimiter,
} from './modules/limits/rate-limiter';
import { PolicyController } from './modules/policy/policy.controller';
import { POLICY_STORE, PolicyStore } from './modules/policy/policy.store';
import { POLICY_REPLAY, PolicyReplayService } from './modules/policy/replay';
import { FetchSlackApi, SLACK_API, type SlackApi } from './modules/slack/slack-api';
import {
  SlackController,
  SlackInteractionsController,
} from './modules/slack/slack.controller';
import { SlackInteractiveNotifier } from './modules/slack/slack-notifier';
import { SLACK, SlackService } from './modules/slack/slack.service';
import { EvidenceCollector } from './modules/standards/evidence-collector';
import { StandardsController } from './modules/standards/standards.controller';
import { STANDARDS, StandardsService } from './modules/standards/standards.service';
import { SetupController } from './modules/setup/setup.controller';
import { SETUP, SetupService } from './modules/setup/setup.service';
import {
  InvitesController,
  OperatorController,
} from './modules/waitlist/invites.controller';
import { INVITES, InvitesService } from './modules/waitlist/invites.service';
import { OperatorSignInController } from './modules/operator-signin/operator-signin.controller';
import {
  OPERATOR_SIGNIN,
  OperatorSignInService,
} from './modules/operator-signin/operator-signin.service';
import { RUN_CONTROL, RunControlService } from './modules/limits/run';
import {
  AttackTestController,
  VerifiedController,
} from './modules/attack-test/attack-test.controller';
import {
  ATTACK_TEST,
  AttackTestService,
} from './modules/attack-test/attack-test.service';
import { ToolsController } from './modules/tools/tools.controller';
import { TOOLS, ToolsService } from './modules/tools/tools.service';
import { ResultsController } from './modules/results/results.controller';
import { RESULTS, ResultsService } from './modules/results/results.service';
import { RunControlController } from './modules/limits/run.controller';
import { TracesController } from './modules/traces/traces.controller';
import { TRACES, TracesService } from './modules/traces/traces.service';
import { UsageController } from './modules/usage/usage.controller';
import { USAGE, UsageService } from './modules/usage/usage.service';
import { WaitlistController } from './modules/waitlist/waitlist.controller';
import { WAITLIST, WaitlistService } from './modules/waitlist/waitlist.service';
import { startTelemetry, TELEMETRY, type Telemetry } from './modules/telemetry/telemetry';
import {
  DeterministicFailureGrouper,
  FAILURE_GROUPER,
  type FailureGrouper,
} from './modules/watch/failure-grouper';
import { WatchController } from './modules/watch/watch.controller';
import { WATCH, WatchService } from './modules/watch/watch.service';

const TRACE_PURGE_EVERY_MS = 60 * 60 * 1000;

export const PG_POOL = Symbol('PG_POOL');
export const REDIS = Symbol('REDIS');

// The one place where the plain services are wired together. Core classes
// have no framework decorators; each is built here by a factory, which is
// also exactly how the tests build them.
const CONTROLLERS = [
  HealthController,
  DecisionsController,
  ResultsController,
  ToolsController,
  PeopleSignInController,
  PeopleController,
  PassportController,
  CertificationController,
  CertifiedController,
  BillingController,
  BillingWebhookController,
  ProgrammeController,
  ProgrammeOperatorController,
  IncidentsController,
  ExposureController,
  RequirementsController,
  RequiredController,
  FeedController,
  LossesController,
  BenchmarkController,
  AttackTestController,
  VerifiedController,
  ApprovalsController,
  AgentsController,
  AlertsController,
  PolicyController,
  EvidenceController,
  AuthController,
  GatewayKeysController,
  KeysController,
  SetupController,
  WaitlistController,
  TracesController,
  RunControlController,
  UsageController,
  OperatorController,
  OperatorSignInController,
  InvitesController,
  WatchController,
  SlackController,
  SlackInteractionsController,
  StandardsController,
  EditionController,
];

const PROVIDERS: Provider[] = [
  ApiKeyGuard,
  { provide: ENV, useFactory: () => loadEnv() },
  { provide: CLOCK, useValue: systemClock },
  {
    // Before anything makes a span. Exports nothing unless configured.
    provide: TELEMETRY,
    inject: [ENV],
    useFactory: (env: Env) => startTelemetry(env.OTEL_TRACES_EXPORTER),
  },
  {
    provide: PG_POOL,
    inject: [ENV],
    useFactory: (env: Env) => createPool(env.DATABASE_URL),
  },
  { provide: DB, inject: [PG_POOL], useFactory: (pool: Pool) => createDb(pool) },
  {
    provide: REDIS,
    inject: [ENV],
    useFactory: (env: Env) => (env.REDIS_URL ? new Redis(env.REDIS_URL) : null),
  },
  {
    provide: RATE_LIMITER,
    inject: [REDIS, CLOCK],
    useFactory: (redis: Redis | null, clock: Clock): RateLimiter =>
      redis ? new RedisRateLimiter(redis, clock) : new InMemoryRateLimiter(clock),
  },
  {
    // Null unless SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET are set.
    provide: SLACK_API,
    inject: [ENV],
    useFactory: (env: Env): SlackApi | null =>
      env.SLACK_BOT_TOKEN ? new FetchSlackApi(env.SLACK_BOT_TOKEN) : null,
  },
  {
    // Slack buttons when configured and the tenant has a channel; else a
    // plain webhook message, else the log.
    provide: APPROVAL_NOTIFIER,
    inject: [ENV, DB, SLACK_API, RATE_LIMITER, CLOCK],
    useFactory: (
      env: Env,
      db: Db,
      slackApi: SlackApi | null,
      limiter: RateLimiter,
      clock: Clock,
    ): ApprovalNotifier => {
      const plain = env.SLACK_WEBHOOK_URL
        ? new SlackWebhookNotifier(env.SLACK_WEBHOOK_URL)
        : new LogNotifier();
      const first = slackApi ? new SlackInteractiveNotifier(db, slackApi, plain) : plain;
      // On a hosted service, the receiver that emails an organisation about
      // its alerts also emails it about an action that waits for a person
      // (docs/adr/0035).
      if (!(env.USAGE_ALERT_WEBHOOK_URL && env.RISKBOUND_OPERATOR_KEY)) return first;
      return new AllApprovalNotifiers([
        first,
        new InBackground(
          new OperatorMailApprovalNotifier(
            db,
            {
              url: env.USAGE_ALERT_WEBHOOK_URL,
              secret: env.RISKBOUND_OPERATOR_KEY,
              fetch,
            },
            limiter,
            clock,
          ),
        ),
      ]);
    },
  },
  {
    provide: APPROVAL_EMAIL,
    inject: [DB, CLOCK, EVENT_LOG, ENV],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, env: Env) =>
      new ApprovalEmailSettings(
        db,
        clock,
        eventLog,
        Boolean(env.USAGE_ALERT_WEBHOOK_URL && env.RISKBOUND_OPERATOR_KEY),
      ),
  },
  {
    // Where a raised alert goes (docs/adr/0030): the organisation's Slack
    // channel when Slack is set up, else the server's Slack webhook; the
    // operator's alert webhook when set; and always the log.
    provide: ALERT_NOTIFIER,
    inject: [ENV, DB, SLACK_API, RATE_LIMITER],
    useFactory: (
      env: Env,
      db: Db,
      slackApi: SlackApi | null,
      limiter: RateLimiter,
    ): AlertNotifier => {
      const notifiers: AlertNotifier[] = [new LogAlertNotifier()];
      if (slackApi) notifiers.push(new SlackAlertNotifier(db, slackApi));
      else if (env.SLACK_WEBHOOK_URL) {
        notifiers.push(new SlackWebhookAlertNotifier(env.SLACK_WEBHOOK_URL));
      }
      if (env.ALERT_WEBHOOK_URL) {
        notifiers.push(
          new WebhookAlertNotifier(env.ALERT_WEBHOOK_URL, env.ALERT_WEBHOOK_SECRET),
        );
      }
      // On a hosted service, the receiver that emails an organisation about
      // its usage also emails it about an alert.
      if (env.USAGE_ALERT_WEBHOOK_URL && env.RISKBOUND_OPERATOR_KEY) {
        notifiers.push(
          new OperatorMailAlertNotifier(
            db,
            {
              url: env.USAGE_ALERT_WEBHOOK_URL,
              secret: env.RISKBOUND_OPERATOR_KEY,
              fetch,
            },
            limiter,
          ),
        );
      }
      return new AllAlertNotifiers(notifiers);
    },
  },
  {
    provide: ALERTS,
    inject: [DB, CLOCK, EVENT_LOG, ALERT_NOTIFIER, ENV],
    useFactory: (
      db: Db,
      clock: Clock,
      eventLog: EventLog,
      notifier: AlertNotifier,
      env: Env,
    ) =>
      new AlertsService(
        db,
        clock,
        eventLog,
        notifier,
        Boolean(env.USAGE_ALERT_WEBHOOK_URL && env.RISKBOUND_OPERATOR_KEY),
      ),
  },
  {
    provide: SLACK,
    inject: [DB, CLOCK, EVENT_LOG, APPROVALS, SLACK_API, ENV],
    useFactory: (
      db: Db,
      clock: Clock,
      eventLog: EventLog,
      approvals: ApprovalsService,
      api: SlackApi | null,
      env: Env,
    ) =>
      new SlackService({
        db,
        clock,
        eventLog,
        approvals,
        api,
        signingSecret: env.SLACK_SIGNING_SECRET ?? null,
      }),
  },
  {
    provide: SIGNING_KEYS,
    inject: [DB],
    useFactory: (db: Db) => new SigningKeyStore(db),
  },
  {
    // The key is registered before anything can sign with it, so every
    // signature names a key that verify and export can find.
    provide: EVENT_SIGNER,
    inject: [ENV, SIGNING_KEYS, CLOCK, KMS_SIGNER],
    useFactory: async (
      env: Env,
      keys: SigningKeyStore,
      clock: Clock,
      kms: KmsSignerFactory | null,
    ) => {
      const signer = await createSigner(env, kms);
      if (signer) await keys.register(await signer.publicKey(), clock());
      return signer;
    },
  },
  {
    provide: EVENT_LOG,
    inject: [EVENT_SIGNER],
    useFactory: (signer: EventSigner | null) => new EventLog(signer),
  },
  {
    provide: EVIDENCE,
    inject: [DB, SIGNING_KEYS, CLOCK, EVIDENCE_SEALING],
    useFactory: (
      db: Db,
      keys: SigningKeyStore,
      clock: Clock,
      sealing: EvidenceSealing | null,
    ) => new EvidenceService(db, keys, clock, sealing),
  },
  {
    provide: API_KEYS,
    inject: [DB, CLOCK],
    useFactory: (db: Db, clock: Clock) => new ApiKeysService(db, clock),
  },
  {
    // Agent and admin keys through the API, and the SSO rule for making
    // any key (docs/adr/0017).
    provide: KEYS,
    inject: [DB, CLOCK, EVENT_LOG, SIGN_IN_RULE],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, rule: SignInRule) =>
      new KeysService(db, clock, eventLog, rule),
  },
  {
    // What a failure cost, and the pooled benchmark (docs/adr/0043).
    provide: LOSSES,
    inject: [DB, CLOCK, EVENT_LOG],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog) =>
      new LossesService({ db, clock, eventLog }),
  },
  {
    // A feed for security tools: the record, in order, cut down to what a
    // log collector should hold (docs/adr/0042).
    provide: FEED,
    inject: [DB, RATE_LIMITER],
    useFactory: (db: Db, limiter: RateLimiter) => new FeedService({ db, limiter }),
  },
  {
    // A passport for an agent, and admitting an outside agent on one
    // (docs/adr/0041). Off on a server that signs nothing.
    provide: PASSPORTS,
    inject: [DB, CLOCK, EVENT_LOG, RATE_LIMITER, EVENT_SIGNER, SIGNING_KEYS],
    useFactory: (
      db: Db,
      clock: Clock,
      eventLog: EventLog,
      limiter: RateLimiter,
      signer: EventSigner | null,
      keys: SigningKeyStore,
    ) => new PassportService({ db, clock, eventLog, limiter, signer, keys }),
  },
  {
    // Billing (docs/adr/0051). Off unless all three Stripe settings are set.
    provide: BILLING,
    inject: [DB, CLOCK, EVENT_LOG, ENV],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, env: Env) =>
      new BillingService({
        db,
        clock,
        eventLog,
        stripe:
          env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_ID
            ? {
                secretKey: env.STRIPE_SECRET_KEY,
                webhookSecret: env.STRIPE_WEBHOOK_SECRET,
                priceId: env.STRIPE_PRICE_ID,
                meterEvent: env.STRIPE_METER_EVENT,
              }
            : null,
        dashboardUrl: env.DASHBOARD_URL,
      }),
  },
  {
    // The cover programme (docs/adr/0052). Off unless it is switched on
    // and a provider, a cap and the terms are all given.
    provide: PROGRAMME,
    inject: [DB, CLOCK, EVENT_LOG, ENV],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, env: Env) =>
      new ProgrammeService({
        db,
        clock,
        eventLog,
        settings:
          env.COVER_PROGRAMME &&
          env.COVER_PROGRAMME_PROVIDER &&
          env.COVER_PROGRAMME_CAP_MINOR &&
          env.COVER_PROGRAMME_TERMS_VERSION &&
          env.COVER_PROGRAMME_TERMS_URL
            ? {
                provider: env.COVER_PROGRAMME_PROVIDER,
                capMinor: env.COVER_PROGRAMME_CAP_MINOR,
                currency: env.COVER_PROGRAMME_CURRENCY,
                termsVersion: env.COVER_PROGRAMME_TERMS_VERSION,
                termsUrl: env.COVER_PROGRAMME_TERMS_URL,
              }
            : null,
      }),
  },
  {
    // Incidents (docs/adr/0050).
    provide: INCIDENTS,
    inject: [DB, CLOCK, EVENT_LOG, EVENT_SIGNER],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, signer: EventSigner | null) =>
      new IncidentsService({ db, clock, eventLog, signer }),
  },
  {
    // Riskbound Certified (docs/adr/0049).
    provide: CERTIFICATION,
    inject: [DB, CLOCK, EVENT_LOG, EVENT_SIGNER],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, signer: EventSigner | null) =>
      new CertificationService({ db, clock, eventLog, signer }),
  },
  {
    // What an admin says each tool exposes (docs/adr/0047).
    provide: TOOL_EXPOSURE,
    inject: [DB, CLOCK, EVENT_LOG],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog) =>
      new ToolExposureService({ db, clock, eventLog }),
  },
  {
    // What an organisation requires of an outside agent (docs/adr/0045).
    provide: REQUIREMENTS,
    inject: [DB, CLOCK, EVENT_LOG, RATE_LIMITER, PASSPORTS],
    useFactory: (
      db: Db,
      clock: Clock,
      eventLog: EventLog,
      limiter: RateLimiter,
      passports: PassportService,
    ) => new RequirementsService({ db, clock, eventLog, limiter, passports }),
  },
  {
    // People who sign in to the dashboard as themselves, with a passkey
    // (docs/adr/0040). Off until DASHBOARD_URL says where the dashboard is.
    provide: PEOPLE,
    inject: [DB, CLOCK, EVENT_LOG, RATE_LIMITER, DASHBOARD_SSO, ENV],
    useFactory: (
      db: Db,
      clock: Clock,
      eventLog: EventLog,
      limiter: RateLimiter,
      sso: DashboardSso,
      env: Env,
    ) =>
      new PeopleService({
        db,
        clock,
        eventLog,
        limiter,
        dashboardUrl: env.DASHBOARD_URL ?? null,
        ssoRequired: (tenantId) => sso.requiresSso(tenantId),
        // On a hosted service, the receiver that emails a person their link.
        receiver:
          env.USAGE_ALERT_WEBHOOK_URL && env.RISKBOUND_OPERATOR_KEY
            ? {
                url: env.USAGE_ALERT_WEBHOOK_URL,
                secret: env.RISKBOUND_OPERATOR_KEY,
                fetch,
              }
            : null,
      }),
  },
  {
    // One answer for the guard, approvals and keys: must a person sign in as
    // themselves here, and whose session is this. An identity provider's
    // rule comes first, because where it is on a passkey does not sign in.
    provide: SIGN_IN_RULE,
    inject: [DASHBOARD_SSO, PEOPLE],
    useFactory: (sso: DashboardSso, people: PeopleService): SignInRule => ({
      required: async (tenantId) =>
        (await sso.requiresSso(tenantId))
          ? 'sso'
          : (await people.required(tenantId))
            ? 'people'
            : null,
      findSession: async (token) =>
        (await sso.findSession(token)) ?? (await people.findSession(token)),
    }),
  },
  {
    provide: SETUP,
    inject: [DB, ENV],
    useFactory: (db: Db, env: Env) => new SetupService(db, env.RISKBOUND_MODE),
  },
  {
    provide: TRACES,
    inject: [DB, EVENT_LOG, RATE_LIMITER, CLOCK],
    useFactory: (db: Db, eventLog: EventLog, limiter: RateLimiter, clock: Clock) =>
      new TracesService(db, eventLog, limiter, clock),
  },
  {
    provide: RUN_CONTROL,
    inject: [DB, CLOCK, EVENT_LOG],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog) =>
      new RunControlService(db, clock, eventLog),
  },
  {
    provide: USAGE,
    inject: [DB, CLOCK, ENV],
    useFactory: (db: Db, clock: Clock, env: Env) =>
      new UsageService(
        db,
        clock,
        env.CLOUD_FREE_ACTIONS,
        env.USAGE_ALERT_WEBHOOK_URL && env.RISKBOUND_OPERATOR_KEY
          ? {
              url: env.USAGE_ALERT_WEBHOOK_URL,
              secret: env.RISKBOUND_OPERATOR_KEY,
              fetch,
            }
          : null,
      ),
  },
  {
    // What a tool sent back, checked before the agent reads it (ADR 0037).
    provide: RESULTS,
    inject: [DB, POLICY_STORE, RATE_LIMITER, EVENT_LOG, CLOCK, ALERTS],
    useFactory: (
      db: Db,
      policies: PolicyStore,
      limiter: RateLimiter,
      eventLog: EventLog,
      clock: Clock,
      alerts: AlertsService,
    ) => new ResultsService({ db, policies, limiter, eventLog, clock, alerts }),
  },
  {
    // The tools each agent is offered, and which a person approved (ADR 0038).
    provide: TOOLS,
    inject: [DB, EVENT_LOG, CLOCK, ALERTS],
    useFactory: (db: Db, eventLog: EventLog, clock: Clock, alerts: AlertsService) =>
      new ToolsService({ db, eventLog, clock, alerts }),
  },
  {
    // Known attacks tried against the live policy and setup (ADR 0039).
    provide: ATTACK_TEST,
    inject: [DB, POLICY_STORE, ALERTS, EVENT_LOG, EVENT_SIGNER, CLOCK],
    useFactory: (
      db: Db,
      policies: PolicyStore,
      alerts: AlertsService,
      eventLog: EventLog,
      signer: EventSigner | null,
      clock: Clock,
    ) => new AttackTestService({ db, policies, alerts, eventLog, signer, clock }),
  },
  {
    provide: INVITES,
    inject: [DB, CLOCK, ENV],
    useFactory: (db: Db, clock: Clock, env: Env) =>
      new InvitesService(db, clock, env.WAITLIST, env.RISKBOUND_OPERATOR_KEY),
  },
  {
    // The operator's console signs people in with passkeys (ADR 0036). On
    // only where the rest of the operator's routes are.
    provide: OPERATOR_SIGNIN,
    inject: [DB, CLOCK, RATE_LIMITER, ENV],
    useFactory: (db: Db, clock: Clock, limiter: RateLimiter, env: Env) =>
      new OperatorSignInService(
        db,
        clock,
        limiter,
        env.WAITLIST && Boolean(env.RISKBOUND_OPERATOR_KEY),
      ),
  },
  {
    provide: WAITLIST,
    inject: [DB, CLOCK, ENV],
    useFactory: (db: Db, clock: Clock, env: Env) =>
      new WaitlistService(db, clock, env.WAITLIST),
  },
  {
    provide: GATEWAY_KEYS,
    inject: [DB, CLOCK, EVENT_LOG],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog) =>
      new GatewayKeysService(db, clock, eventLog),
  },
  {
    provide: POLICY_STORE,
    inject: [DB, CLOCK, EVENT_LOG],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog) =>
      new PolicyStore(db, clock, eventLog),
  },
  {
    // Policy replay (docs/adr/0031). Reads only.
    provide: POLICY_REPLAY,
    inject: [DB, POLICY_STORE, RATE_LIMITER, CLOCK],
    useFactory: (db: Db, policies: PolicyStore, limiter: RateLimiter, clock: Clock) =>
      new PolicyReplayService(db, policies, limiter, clock),
  },
  {
    provide: AGENTS,
    inject: [DB, CLOCK, EVENT_LOG, ALERTS],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog, alerts: AlertsService) =>
      new AgentsService(db, clock, eventLog, alerts),
  },
  {
    provide: APPROVALS,
    inject: [DB, CLOCK, EVENT_LOG],
    useFactory: (db: Db, clock: Clock, eventLog: EventLog) =>
      new ApprovalsService(db, clock, eventLog),
  },
  {
    // The behaviour model: learns each agent's normal (ADR 0021).
    provide: BEHAVIOUR,
    inject: [DB, CLOCK],
    useFactory: (db: Db, clock: Clock) => new BehaviourService({ db, clock }),
  },
  {
    provide: DECISIONS,
    inject: [
      DB,
      POLICY_STORE,
      RATE_LIMITER,
      APPROVAL_NOTIFIER,
      CLOCK,
      ENV,
      EVENT_LOG,
      BEHAVIOUR,
      ALERTS,
      PASSPORTS,
    ],
    useFactory: (
      db: Db,
      policies: PolicyStore,
      limiter: RateLimiter,
      notifier: ApprovalNotifier,
      clock: Clock,
      env: Env,
      eventLog: EventLog,
      behaviour: BehaviourService,
      alerts: AlertsService,
      passports: PassportService,
    ) =>
      new DecisionsService({
        passports,
        db,
        policies,
        limiter,
        notifier,
        clock,
        approvalTtlSeconds: env.APPROVAL_TTL_SECONDS,
        eventLog,
        behaviour,
        alerts,
      }),
  },
  // The deterministic grouper. A model-based grouper would be another
  // implementation of the same port (ADR 0010).
  { provide: FAILURE_GROUPER, useFactory: () => new DeterministicFailureGrouper() },
  {
    provide: WATCH,
    inject: [DB, POLICY_STORE, FAILURE_GROUPER, CLOCK, ALERTS],
    useFactory: (
      db: Db,
      policies: PolicyStore,
      grouper: FailureGrouper,
      clock: Clock,
      alerts: AlertsService,
    ) => new WatchService(db, policies, grouper, clock, alerts),
  },
  {
    // Standards packs (Phase 5). Reads only, and signs packs with the
    // same key as the evidence log (ADR 0013).
    provide: STANDARDS,
    inject: [DB, EVIDENCE, EVENT_SIGNER, CLOCK],
    useFactory: (
      db: Db,
      evidence: EvidenceService,
      signer: EventSigner | null,
      clock: Clock,
    ) => new StandardsService(new EvidenceCollector(db, evidence), signer, clock),
  },
];

// The Community fillings of the ports an Enterprise edition may fill
// instead (docs/adr/0018). Each one fails closed: config that asks for an
// Enterprise feature stops the server at boot.
const COMMUNITY_PORTS: Provider[] = [
  // No SSO sessions, and no tenant requires SSO. SSO settings in the
  // environment change nothing here, so say so.
  {
    provide: DASHBOARD_SSO,
    inject: [ENV],
    useFactory: (env: Env): DashboardSso => {
      if (env.SSO_CLIENT_SECRETS || env.SSO_REDIRECT_URIS.length > 0) {
        console.warn(
          'SSO_CLIENT_SECRETS and SSO_REDIRECT_URIS are ignored: SSO is part of Riskbound Enterprise',
        );
      }
      return new NoDashboardSso();
    },
  },
  // Only the local signer. EVIDENCE_SIGNER=kms refuses to start.
  { provide: KMS_SIGNER, useValue: null },
  // No sealing. Any EVIDENCE_SEALER other than "none" refuses to start.
  {
    provide: EVIDENCE_SEALING,
    inject: [ENV],
    useFactory: (env: Env): EvidenceSealing | null => {
      if (env.EVIDENCE_SEALER !== 'none') {
        throw enterpriseConfigError(
          'evidence_sealing',
          `EVIDENCE_SEALER=${env.EVIDENCE_SEALER}`,
        );
      }
      return null;
    },
  },
];

function tokenOf(provider: Provider): unknown {
  return typeof provider === 'function' ? provider : provider.provide;
}

@Module({})
export class AppModule
  implements NestModule, OnApplicationBootstrap, OnApplicationShutdown
{
  // The app for one edition. With null, Community: Enterprise routes answer
  // 402 and every port has its Community filling. With an edition from
  // ee/ (src/edition/load-edition.ts), its controllers and providers are
  // added, and a port it fills drops the Community filling.
  static register(edition: EnterpriseEdition | null): DynamicModule {
    const filled = new Set((edition?.providers ?? []).map(tokenOf));
    return {
      module: AppModule,
      controllers: [
        ...CONTROLLERS,
        ...(edition ? edition.controllers : [EnterpriseOnlyController]),
      ],
      providers: [
        ...PROVIDERS,
        { provide: EDITION, useValue: editionInfo(edition) },
        ...COMMUNITY_PORTS.filter((p) => !filled.has(tokenOf(p))),
        ...(edition?.providers ?? []),
      ],
    };
  }

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Db,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis | null,
    @Inject(EVIDENCE_SEALING) private readonly sealing: EvidenceSealing | null,
    @Inject(TELEMETRY) private readonly telemetry: Telemetry | null,
    @Inject(EVENT_LOG) private readonly eventLog: EventLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(TRACES) private readonly traces: TracesService,
    @Inject(BILLING) private readonly billing: BillingService,
    @Inject(CERTIFICATION) private readonly certification: CertificationService,
  ) {}

  private purgeTimer: NodeJS.Timeout | null = null;
  private billingTimer: NodeJS.Timeout | null = null;
  private certificateTimer: NodeJS.Timeout | null = null;

  // Every request starts with no tenant. The auth guard binds the tenant of
  // the API key, and row-level security keeps the request to it.
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_req: unknown, _res: unknown, next: () => void) => runInRequestScope(next))
      .forRoutes('*');
  }

  async onApplicationBootstrap(): Promise<void> {
    // Production refuses to start on a database role that row-level security
    // does not bind. Elsewhere it is a warning, since local setups often
    // connect as the owner.
    const problem = await rowSecurityProblem(this.db);
    if (problem && this.env.NODE_ENV === 'production') throw new Error(problem);
    if (problem && this.env.NODE_ENV === 'development') console.warn(problem);
    // Self-host first run: one tenant and one admin key, only while the
    // database has no tenant. Every later start makes nothing (ADR 0017).
    if (this.env.RISKBOUND_MODE === 'self_host') {
      const made = await createFirstTenant(this.db, this.env.RISKBOUND_TENANT_NAME, {
        eventLog: this.eventLog,
        now: this.clock(),
      });
      if (made) console.warn(firstRunBanner(made, this.env.RISKBOUND_TENANT_NAME));
    }
    // Sealing runs in the background, off the request path.
    this.sealing?.start();
    // Stored trace text is deleted once it is past its expiry (ADR 0029).
    // A read never shows expired text, so a late purge exposes nothing.
    // Runs nobody ended are closed after a day, and the steps of old runs
    // are deleted after TRACE_RETENTION_DAYS. Their seals stay.
    this.purgeTimer = setInterval(() => {
      this.traces
        .purgeExpired()
        .then(() => this.traces.closeStale())
        .then(() => this.traces.purgeSteps(this.env.TRACE_RETENTION_DAYS))
        .catch((err) => console.error('trace housekeeping failed', err));
    }, TRACE_PURGE_EVERY_MS);
    this.purgeTimer.unref();
    // Listed certificates are checked against the standard again, the
    // stalest first (ADR 0049), so the public directory only ever reads.
    this.certificateTimer = setInterval(() => {
      this.certification
        .recheckListed()
        .catch((err) => console.error('certificate recheck failed', err));
    }, TRACE_PURGE_EVERY_MS);
    this.certificateTimer.unref();
    // Paying organisations' checked actions are reported to Stripe every
    // hour (ADR 0051). Off, and no timer, without the Stripe settings.
    if (this.billing.open) {
      this.billingTimer = setInterval(() => {
        this.billing.report().catch((err) => console.error('billing report failed', err));
      }, TRACE_PURGE_EVERY_MS);
      this.billingTimer.unref();
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.purgeTimer) clearInterval(this.purgeTimer);
    if (this.billingTimer) clearInterval(this.billingTimer);
    if (this.certificateTimer) clearInterval(this.certificateTimer);
    await this.sealing?.stop();
    await this.pool.end();
    this.redis?.disconnect();
    await this.telemetry?.shutdown();
  }
}
