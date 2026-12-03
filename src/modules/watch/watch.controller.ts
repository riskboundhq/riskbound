import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { BEHAVIOUR, BehaviourService } from '../behaviour/behaviour.service';
import { WATCH, WatchService } from './watch.service';

const windowDays = z.coerce.number().int().min(1).max(365);

const inventorySchema = z.object({ window_days: windowDays.optional() });
const scoreSchema = z.object({ window_days: windowDays.default(30) });
const historySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const failuresSchema = z.object({
  window_days: windowDays.default(30),
  agent: z.string().min(1).max(120).optional(),
});

// Phase 4: inventory, risk scores and failure groups. Admin only, like the
// decision log: an agent key never sees the whole tenant.
@Controller('v1/watch')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class WatchController {
  constructor(
    @Inject(WATCH) private readonly watch: WatchService,
    @Inject(BEHAVIOUR) private readonly behaviour: BehaviourService,
  ) {}

  // Every agent, its tools, the actions it asked for and how they ended.
  @Get('inventory')
  inventory(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(inventorySchema)) query: z.infer<typeof inventorySchema>,
  ) {
    return this.watch.inventory(principal.tenantId, query.window_days);
  }

  // The live score for one agent, with every part's inputs and reasons.
  @Get('agents/:key/score')
  score(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Query(new ZodPipe(scoreSchema)) query: z.infer<typeof scoreSchema>,
  ) {
    return this.watch.score(principal.tenantId, key, query.window_days);
  }

  // What the behaviour model has learned about one agent, the recent
  // actions it found unusual, and the policy changes people's answers
  // suggest (ADR 0021).
  @Get('agents/:key/behaviour')
  behaviourOf(@CurrentPrincipal() principal: Principal, @Param('key') key: string) {
    return this.behaviour.overview(principal.tenantId, key);
  }

  // Saved scores for one agent, newest first.
  @Get('agents/:key/scores')
  history(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Query(new ZodPipe(historySchema)) query: z.infer<typeof historySchema>,
  ) {
    return this.watch.savedScores(principal.tenantId, key, query.limit);
  }

  // Scores every agent now and saves the scores with their inputs.
  @Post('scores')
  @HttpCode(200)
  save(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(scoreSchema)) query: z.infer<typeof scoreSchema>,
  ) {
    return this.watch.saveScores(principal.tenantId, query.window_days);
  }

  // Failures in the window, grouped by cause.
  @Get('failures')
  failures(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(failuresSchema)) query: z.infer<typeof failuresSchema>,
  ) {
    return this.watch.failures(principal.tenantId, {
      windowDays: query.window_days,
      agent: query.agent,
    });
  }
}
