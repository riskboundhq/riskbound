import type { Provider } from '@nestjs/common';
import { CLOCK, type Clock } from '../../src/common/clock';
import { ENV, type Env } from '../../src/config/env';
import { DB, type Db } from '../../src/db/types';
import type { EnterpriseEdition } from '../../src/edition/edition';
import { DASHBOARD_SSO } from '../../src/modules/auth/dashboard-sso';
import { EVENT_LOG, type EventLog } from '../../src/modules/decisions/event-log';
import { KMS_SIGNER } from '../../src/modules/evidence/create-signer';
import {
  EVIDENCE,
  type EvidenceService,
} from '../../src/modules/evidence/evidence.service';
import { EVIDENCE_SEALING } from '../../src/modules/evidence/sealing';
import { EVENT_SIGNER, type EventSigner } from '../../src/modules/evidence/signer';
import { POLICY_STORE, type PolicyStore } from '../../src/modules/policy/policy.store';
import { WATCH, type WatchService } from '../../src/modules/watch/watch.service';
import { createKmsSigner } from './evidence/kms-signer-factory';
import { PLACEHOLDER_BASE_RATES } from './insure/base-rates';
import { LOSSES, type LossesService } from '../../src/modules/losses/losses.service';
import { ClaimsService, CLAIMS } from './insure/claims.service';
import { ClaimsController, CoverController } from './insure/cover.controller';
import { COVER, CoverService } from './insure/cover.service';
import { FactorPriceModel } from './insure/factor-model';
import { InsureController } from './insure/insure.controller';
import { INSURE, InsureService } from './insure/insure.service';
import { PRICE_MODEL, type RiskPriceModel } from './insure/price-model';
import { createEvidenceSealing } from './sealing/evidence-sealing';
import { OidcClient } from './sso/oidc';
import { SamlClient } from './sso/saml';
import { SsoController, SsoSignInController } from './sso/sso.controller';
import { EnvSsoSecretStore, SSO_SECRETS, type SsoSecretStore } from './sso/sso-secrets';
import { SSO, SsoService } from './sso/sso.service';

// The Riskbound Enterprise edition. Commercial licence: see ee/LICENSE.
//
// Community loads this file only through src/edition/load-edition.ts, and
// only when the edition gate allows it (docs/adr/0018). It adds the
// Enterprise controllers and services, and fills Community's ports:
// DASHBOARD_SSO, KMS_SIGNER and EVIDENCE_SEALING.
export function createEnterpriseEdition(): EnterpriseEdition {
  const providers: Provider[] = [
    // ---- SSO for the dashboard (docs/adr/0016).
    {
      provide: SSO_SECRETS,
      inject: [ENV],
      useFactory: (env: Env): SsoSecretStore =>
        new EnvSsoSecretStore(env.SSO_CLIENT_SECRETS),
    },
    {
      // Off for a tenant until it has SSO settings.
      provide: SSO,
      inject: [DB, CLOCK, EVENT_LOG, SSO_SECRETS, ENV],
      useFactory: (
        db: Db,
        clock: Clock,
        eventLog: EventLog,
        secrets: SsoSecretStore,
        env: Env,
      ) =>
        new SsoService({
          db,
          clock,
          eventLog,
          secrets,
          oidc: new OidcClient({
            requireHttps: env.NODE_ENV === 'production',
            now: clock,
          }),
          saml: new SamlClient({ requireHttps: env.NODE_ENV === 'production' }),
          redirectUris: env.SSO_REDIRECT_URIS,
        }),
    },
    { provide: DASHBOARD_SSO, useExisting: SSO },

    // ---- KMS signing (docs/adr/0007).
    { provide: KMS_SIGNER, useValue: createKmsSigner },

    // ---- Sealing to S3 Object Lock or a directory (docs/adr/0009). Null
    // when EVIDENCE_SEALER is "none".
    {
      provide: EVIDENCE_SEALING,
      inject: [ENV, DB, CLOCK],
      useFactory: (env: Env, db: Db, clock: Clock) =>
        createEvidenceSealing(env, db, clock),
    },

    // ---- Insure (docs/adr/0014). One transparent model with placeholder
    // base rates until an insurer supplies real ones. Another model is
    // another implementation of the same port.
    {
      provide: PRICE_MODEL,
      useFactory: () => new FactorPriceModel(PLACEHOLDER_BASE_RATES),
    },
    {
      provide: INSURE,
      inject: [
        DB,
        WATCH,
        POLICY_STORE,
        EVIDENCE,
        PRICE_MODEL,
        EVENT_SIGNER,
        CLOCK,
        LOSSES,
      ],
      useFactory: (
        db: Db,
        watch: WatchService,
        policies: PolicyStore,
        evidence: EvidenceService,
        model: RiskPriceModel,
        signer: EventSigner | null,
        clock: Clock,
        losses: LossesService,
      ) =>
        new InsureService({
          losses,
          db,
          watch,
          policies,
          evidence,
          model,
          rates: PLACEHOLDER_BASE_RATES,
          signer,
          clock,
        }),
    },

    // ---- Cover and claims (docs/adr/0044). Terms a person records, and
    // claims checked against the signed record. Riskbound decides nothing.
    {
      provide: COVER,
      inject: [DB, CLOCK, EVENT_LOG, EVENT_SIGNER],
      useFactory: (
        db: Db,
        clock: Clock,
        eventLog: EventLog,
        signer: EventSigner | null,
      ) => new CoverService({ db, clock, eventLog, signer }),
    },
    {
      provide: CLAIMS,
      inject: [DB, CLOCK, EVENT_LOG, EVIDENCE, COVER, EVENT_SIGNER],
      useFactory: (
        db: Db,
        clock: Clock,
        eventLog: EventLog,
        evidence: EvidenceService,
        covers: CoverService,
        signer: EventSigner | null,
      ) => new ClaimsService({ db, clock, eventLog, evidence, covers, signer }),
    },
  ];

  return {
    features: ['sso', 'kms_signing', 'evidence_sealing', 'insure'],
    controllers: [
      SsoController,
      SsoSignInController,
      InsureController,
      CoverController,
      ClaimsController,
    ],
    providers,
  };
}
