import { Controller, Get, Inject, Query, Res, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../../src/common/zod.pipe';
import {
  ApiKeyGuard,
  CurrentPrincipal,
  Roles,
} from '../../../src/modules/auth/api-key.guard';
import type { Principal } from '../../../src/modules/auth/api-keys.service';
import { INSURE, InsureService } from './insure.service';

// 90 days by default: long enough to see a pattern, short enough to be
// about the agents as they are now.
const windowSchema = z.object({
  window_days: z.coerce.number().int().min(1).max(365).default(90),
});
const packSchema = windowSchema.extend({
  download: z.enum(['0', '1']).default('0'),
});

interface Reply {
  setHeader(name: string, value: string): void;
  send(body: string): void;
}

// Phase 6: exposure, the indicative price and the signed insurer pack.
// Admin only, like Watch. See docs/adr/0014.
@Controller('v1/insure')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class InsureController {
  constructor(@Inject(INSURE) private readonly insure: InsureService) {}

  // Each agent's tools, what it can move, volumes, incidents and score.
  @Get('exposure')
  exposure(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
  ) {
    return this.insure.exposure(principal.tenantId, query.window_days);
  }

  // The indicative yearly figure, its range, every factor and what would
  // lower it.
  @Get('price')
  price(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
  ) {
    return this.insure.price(principal.tenantId, query.window_days);
  }

  // Everything above plus controls, record and evidence status, signed.
  // `download=1` sends it as a file.
  @Get('pack')
  async pack(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(packSchema)) query: z.infer<typeof packSchema>,
    @Res() reply: Reply,
  ) {
    const signed = await this.insure.pack(principal.tenantId, query.window_days);
    reply.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (query.download === '1') {
      reply.setHeader(
        'Content-Disposition',
        `attachment; filename="riskbound-insurer-pack-${principal.tenantId}.json"`,
      );
    }
    reply.send(JSON.stringify(signed, null, 2));
  }
}
