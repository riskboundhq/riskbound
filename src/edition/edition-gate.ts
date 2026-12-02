// Decides whether this server may run the Enterprise features in ee/
// (docs/adr/0018, docs/adr/0020). A port, so how the decision is made can
// change without touching anything that asks it.

import type { KeyObject } from 'node:crypto';
import { checkLicence } from './licence';

export interface EditionDecision {
  enterprise: boolean;
  // Why, in a sentence for the logs.
  reason: string;
}

export interface EditionGate {
  decide(): EditionDecision;
}

// For tests: RISKBOUND_EE=1 and nothing else is Enterprise. main.ts uses
// LicenceEditionGate below, which honours RISKBOUND_EE=1 only outside
// production.
export class EnvEditionGate implements EditionGate {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  decide(): EditionDecision {
    const value = this.env.RISKBOUND_EE;
    if (value === '1') {
      return { enterprise: true, reason: 'RISKBOUND_EE=1' };
    }
    if (value !== undefined && value !== '' && value !== '0') {
      return {
        enterprise: false,
        reason: `RISKBOUND_EE is "${value}", not "1", so Enterprise features stay off`,
      };
    }
    return { enterprise: false, reason: 'RISKBOUND_EE is not set' };
  }
}

// The gate the server uses (docs/adr/0020). Enterprise needs a valid,
// unexpired licence in RISKBOUND_LICENSE, checked offline against the public
// keys in licence.ts. An invalid, expired or unreadable licence decides
// Community, never Enterprise.
//
// RISKBOUND_EE=1 still turns Enterprise on, but only when NODE_ENV is not
// "production", so contributors can work on ee/ locally. Production images
// set NODE_ENV=production, where it needs a licence.
export class LicenceEditionGate implements EditionGate {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly now: () => Date = () => new Date(),
    private readonly keys?: Readonly<Record<string, string | KeyObject>>,
  ) {}

  decide(): EditionDecision {
    const licence = this.env.RISKBOUND_LICENSE?.trim();
    if (licence) {
      const result = checkLicence(licence, this.now(), this.keys);
      if (result.ok) {
        return {
          enterprise: true,
          reason: `licensed to ${result.payload.sub} until ${result.payload.exp}`,
        };
      }
      return { enterprise: false, reason: `RISKBOUND_LICENSE: ${result.reason}` };
    }

    if (this.env.RISKBOUND_EE === '1') {
      if (this.env.NODE_ENV === 'production') {
        return {
          enterprise: false,
          reason:
            'RISKBOUND_EE=1 is a development switch. In production, Enterprise needs a licence in RISKBOUND_LICENSE',
        };
      }
      return {
        enterprise: true,
        reason: 'RISKBOUND_EE=1, development only (NODE_ENV is not production)',
      };
    }
    return {
      enterprise: false,
      reason: 'no RISKBOUND_LICENSE, so this is the Community edition',
    };
  }
}
