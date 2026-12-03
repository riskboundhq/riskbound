import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { USAGE, type UsageService } from './usage.service';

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
}
