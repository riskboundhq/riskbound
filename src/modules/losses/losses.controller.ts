import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  LOSSES,
  listLossesSchema,
  optInSchema,
  recordLossSchema,
  updateLossSchema,
  windowSchema,
  type ListLosses,
  type LossesService,
  type OptIn,
  type RecordLoss,
  type UpdateLoss,
} from './losses.service';

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

// What a failure cost (docs/adr/0043).
@Controller('v1/losses')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class LossesController {
  constructor(@Inject(LOSSES) private readonly losses: LossesService) {}

  @Post()
  record(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(recordLossSchema)) body: RecordLoss,
  ) {
    return this.losses.record(principal.tenantId, body, actor(principal, body.actor));
  }

  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listLossesSchema)) query: ListLosses,
  ) {
    return this.losses.list(principal.tenantId, query);
  }

  // Losses beside the money moved, for each agent and currency.
  @Get('figures')
  async figures(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
  ) {
    return {
      windowDays: query.window_days,
      figures: await this.losses.figures(principal.tenantId, query.window_days),
    };
  }

  @Post(':id')
  @HttpCode(200)
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateLossSchema)) body: UpdateLoss,
  ) {
    return this.losses.update(principal.tenantId, id, body, actor(principal, body.actor));
  }
}

// How an organisation compares with the others that are counted
// (docs/adr/0043).
@Controller('v1/benchmark')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class BenchmarkController {
  constructor(@Inject(LOSSES) private readonly losses: LossesService) {}

  @Get('opt-in')
  optIn(@CurrentPrincipal() principal: Principal) {
    return this.losses.optIn(principal.tenantId);
  }

  @Put('opt-in')
  setOptIn(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(optInSchema)) body: OptIn,
  ) {
    return this.losses.setOptIn(
      principal.tenantId,
      body.on,
      actor(principal, body.actor),
    );
  }

  @Get()
  benchmark(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
  ) {
    return this.losses.benchmark(principal.tenantId, query.window_days);
  }
}
