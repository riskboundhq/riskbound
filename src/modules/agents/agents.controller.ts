import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { AGENTS, AgentsService } from './agents.service';

const registerSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Use lowercase letters, digits, - and _'),
  name: z.string().min(1).max(200),
  daily_spend_cap_minor: z.number().int().nonnegative().nullable().optional(),
  rate_per_minute: z.number().int().positive().nullable().optional(),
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
    });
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
