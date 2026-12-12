import { Body, Controller, Get, HttpCode, Inject, Put, UseGuards } from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  setToolExposureSchema,
  TOOL_EXPOSURE,
  type SetToolExposure,
  type ToolExposureService,
} from './exposure.service';

// What each tool exposes, for an admin to see and correct (docs/adr/0047).
@Controller('v1/exposure')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class ExposureController {
  constructor(@Inject(TOOL_EXPOSURE) private readonly exposure: ToolExposureService) {}

  @Get()
  async list(@CurrentPrincipal() principal: Principal) {
    return { tools: await this.exposure.list(principal.tenantId) };
  }

  // Sets what one tool exposes. `kinds: null` takes the setting away.
  @Put()
  @HttpCode(204)
  async set(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(setToolExposureSchema)) body: SetToolExposure,
  ) {
    await this.exposure.set(
      principal.tenantId,
      body,
      actorOf(principal, body.actor ?? `admin key ${principal.keyId}`),
    );
  }
}
