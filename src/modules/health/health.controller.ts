import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../../db/types';

@Controller()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  // Liveness: the process is up.
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  // Readiness: the database answers. Load balancers should use this one.
  @Get('ready')
  async ready() {
    try {
      await this.db.execute(sql`select 1`);
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException({ status: 'database_unreachable' });
    }
  }
}
