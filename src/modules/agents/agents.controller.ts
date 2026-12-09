import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { AGENTS, AgentsService } from './agents.service';

// The budget for one run of an agent (docs/adr/0033). Null means no limit.
const runMaxActions = z.number().int().min(1).max(1_000_000).nullable();
const runMaxSpendMinor = z.number().int().nonnegative().nullable();
// Up to seven days, which is how long a quiet run's count is kept.
const runMaxMinutes = z.number().int().min(1).max(10_080).nullable();

const registerSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Use lowercase letters, digits, - and _'),
  name: z.string().min(1).max(200),
  daily_spend_cap_minor: z.number().int().nonnegative().nullable().optional(),
  rate_per_minute: z.number().int().positive().nullable().optional(),
  run_max_actions: runMaxActions.optional(),
  run_max_spend_minor: runMaxSpendMinor.optional(),
  run_max_minutes: runMaxMinutes.optional(),
});

// Every field is sent: null takes a limit away.
const runBudgetSchema = z.object({
  max_actions: runMaxActions,
  max_spend_minor: runMaxSpendMinor,
  max_minutes: runMaxMinutes,
  actor: z.string().min(1).max(200),
});

const statusSchema = z.object({
  status: z.enum(['active', 'paused', 'killed']),
  actor: z.string().min(1).max(200),
});

const killSwitchSchema = z.object({
  on: z.boolean(),
  actor: z.string().min(1).max(200),
  reason: z.string().max(500).optional(),
});

@Controller('v1')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class AgentsController {
  constructor(@Inject(AGENTS) private readonly agents: AgentsService) {}

  @Post('agents')
  register(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(registerSchema)) body: z.infer<typeof registerSchema>,
  ) {
    return this.agents.register(principal.tenantId, {
      key: body.key,
      name: body.name,
      dailySpendCapMinor: body.daily_spend_cap_minor,
      ratePerMinute: body.rate_per_minute,
      runMaxActions: body.run_max_actions,
      runMaxSpendMinor: body.run_max_spend_minor,
      runMaxMinutes: body.run_max_minutes,
    });
  }

  // The budget for each run of one agent: actions, spend and minutes.
  @Put('agents/:key/run-budget')
  setRunBudget(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Body(new ZodPipe(runBudgetSchema)) body: z.infer<typeof runBudgetSchema>,
  ) {
    return this.agents.setRunBudget(
      principal.tenantId,
      key,
      {
        runMaxActions: body.max_actions,
        runMaxSpendMinor: body.max_spend_minor,
        runMaxMinutes: body.max_minutes,
      },
      actorOf(principal, body.actor),
    );
  }

  // The tenant itself, including whether the kill switch is on.
  @Get('tenant')
  tenant(@CurrentPrincipal() principal: Principal) {
    return this.agents.getTenant(principal.tenantId);
  }

  @Get('agents')
  list(@CurrentPrincipal() principal: Principal) {
    return this.agents.list(principal.tenantId);
  }

  // Pause, resume or kill one agent.
  @Post('agents/:key/status')
  @HttpCode(200)
  setStatus(
    @CurrentPrincipal() principal: Principal,
    @Param('key') key: string,
    @Body(new ZodPipe(statusSchema)) body: z.infer<typeof statusSchema>,
  ) {
    return this.agents.setStatus(
      principal.tenantId,
      key,
      body.status,
      actorOf(principal, body.actor),
    );
  }

  // Stop, or release, every agent of the tenant at once.
  @Post('kill-switch')
  @HttpCode(200)
  killSwitch(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(killSwitchSchema)) body: z.infer<typeof killSwitchSchema>,
  ) {
    return this.agents.setKillSwitch(
      principal.tenantId,
      body.on,
      actorOf(principal, body.actor),
      body.reason,
    );
  }
}
