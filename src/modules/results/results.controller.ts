import { Body, Controller, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import {
  checkResultSchema,
  RESULTS,
  type CheckResult,
  type ResultsService,
} from './results.service';

// What a tool sent back, checked before it reaches the agent
// (docs/adr/0037). Called by the gateway for every tool call, and by an SDK
// caller that wants its own results checked.
@Controller('v1/results')
@UseGuards(ApiKeyGuard)
export class ResultsController {
  constructor(@Inject(RESULTS) private readonly results: ResultsService) {}

  @Post('check')
  @HttpCode(200)
  check(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(checkResultSchema)) body: CheckResult,
  ) {
    return this.results.check(principal.tenantId, body, principal);
  }
}
