import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { USAGE, type UsageService } from './usage.service';

const valueSchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

@Controller('v1/usage')
@UseGuards(ApiKeyGuard)
export class UsageController {
  constructor(@Inject(USAGE) private readonly usage: UsageService) {}

  // This month's checked actions, and the allowance if there is one.
  @Get()
  @Roles('admin')
  get(@CurrentPrincipal() principal: Principal) {
    return this.usage.usage(principal.tenantId);
  }

  // The money in the actions checked over the last days, by currency and
  // by what Riskbound answered.
  @Get('value')
  @Roles('admin')
  value(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(valueSchema)) query: z.infer<typeof valueSchema>,
  ) {
    return this.usage.value(principal.tenantId, query.days);
  }
}
