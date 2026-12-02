import { sql } from 'drizzle-orm';
import type { Env } from '../../config/env';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';

export const SETUP = Symbol('SETUP');

export type SetupState =
  | { mode: 'multi_tenant' }
  | {
      mode: 'self_host';
      // First run has made the tenant and its admin key.
      tenant: boolean;
      // A live agent key exists.
      agentKey: boolean;
      // A policy is live.
      policy: boolean;
      // Both of the above: the install can make decisions.
      done: boolean;
    };

// How far a self-hosted install has got, for the dashboard's first-run
// page (docs/adr/0017). Asked before anyone signs in, so it answers yes or
// no only, and only in self-host mode. A multi-tenant server says nothing
// about its tenants.
export class SetupService {
  constructor(
    private readonly db: Db,
    private readonly mode: Env['RISKBOUND_MODE'],
  ) {}

  async state(): Promise<SetupState> {
    if (this.mode !== 'self_host') return { mode: 'multi_tenant' };
    const [row] = rowsOf<{
      tenants: number;
      live_agent_keys: number;
      active_policies: number;
    }>(await this.db.execute(sql`select * from riskbound_setup_state()`));
    const tenant = (row?.tenants ?? 0) > 0;
    const agentKey = (row?.live_agent_keys ?? 0) > 0;
    const policy = (row?.active_policies ?? 0) > 0;
    return {
      mode: 'self_host',
      tenant,
      agentKey,
      policy,
      done: tenant && agentKey && policy,
    };
  }
}
