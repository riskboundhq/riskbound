import type { Provider, Type } from '@nestjs/common';
import { DomainError } from '../common/errors';

// What Community knows about the Enterprise edition: its shape, never its
// code. The code is in ee/, under its own licence, and Community builds,
// tests and runs with ee/ deleted (docs/adr/0018).

export const EDITION = Symbol('EDITION');

export type EnterpriseFeature = 'sso' | 'kms_signing' | 'evidence_sealing' | 'insure';

// What a feature is called in messages to people.
const FEATURE_NAMES: Record<EnterpriseFeature, string> = {
  sso: 'Single sign-on for the dashboard',
  kms_signing: 'Signing evidence with AWS KMS',
  evidence_sealing: 'Sealing evidence to a write-once store',
  insure: 'Insure (exposure, risk price and the insurer pack)',
};

// What ee/src/index.ts hands to the app. Providers may fill the Community
// ports below; Community then drops its own default for that port.
export interface EnterpriseEdition {
  readonly features: readonly EnterpriseFeature[];
  readonly controllers: Type<unknown>[];
  readonly providers: Provider[];
}

// Answered by GET /v1/edition, and used by routes that differ by edition.
export interface EditionInfo {
  edition: 'community' | 'enterprise';
  features: EnterpriseFeature[];
}

export function editionInfo(edition: EnterpriseEdition | null): EditionInfo {
  return edition
    ? { edition: 'enterprise', features: [...edition.features] }
    : { edition: 'community', features: [] };
}

// A request for an Enterprise feature on a server that does not run it.
// 402, with a message that says so, never a silent partial answer.
export class EnterpriseFeatureError extends DomainError {
  constructor(feature: EnterpriseFeature) {
    super(
      'enterprise_feature',
      `${FEATURE_NAMES[feature]} is part of Riskbound Enterprise. This server runs the Community edition. See EDITIONS.md`,
      402,
    );
  }
}

// Config that asks for an Enterprise feature on a Community server. Thrown
// at boot, so the server does not start without a protection it was told
// to have.
export function enterpriseConfigError(
  feature: EnterpriseFeature,
  setting: string,
): Error {
  return new Error(
    `${setting} needs Riskbound Enterprise (${FEATURE_NAMES[feature]}). ` +
      'This server runs the Community edition. Change the setting, or add an Enterprise licence in RISKBOUND_LICENSE. See EDITIONS.md',
  );
}
