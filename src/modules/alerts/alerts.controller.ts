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
import { ALERT_KINDS } from '../../db/schema';
import { ApiKeyGuard, CurrentPrincipal, People, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { ALERTS, AlertsService } from './alerts.service';

const listSchema = z.object({
  status: z.enum(['open', 'resolved']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const ruleSchema = z
  .object({
    enabled: z.boolean(),
    threshold: z.number().int().optional(),
    window_minutes: z.number().int().optional(),
  })
  .strict();

const rulesSchema = z.object({
  rules: z
    .object(
      Object.fromEntries(ALERT_KINDS.map((k) => [k, ruleSchema.optional()])) as Record<
        (typeof ALERT_KINDS)[number],
        z.ZodOptional<typeof ruleSchema>
      >,
    )
    // An unknown kind is refused, so a typo does not look like a saved rule.
    .strict(),
  actor: z.string().min(1).max(200),
});

const resolveSchema = z.object({
  actor: z.string().min(1).max(200),
});

// Alerts (docs/adr/0030). Anyone who may read the dashboard reads alerts.
// An approver may resolve one. Only an admin changes the rules.
@Controller('v1/alerts')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class AlertsController {
  constructor(@Inject(ALERTS) private readonly alerts: AlertsService) {}

  @Get()
  list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listSchema)) query: z.infer<typeof listSchema>,
  ) {
    return this.alerts.list(principal.tenantId, query);
  }

  // Declared before the route that takes an id.
  @Get('rules')
  async rules(@CurrentPrincipal() principal: Principal) {
    return { rules: wire(await this.alerts.rules(principal.tenantId)) };
  }

  @Put('rules')
  async setRules(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(rulesSchema)) body: z.infer<typeof rulesSchema>,
  ) {
    const next = Object.fromEntries(
      Object.entries(body.rules)
        .filter(([, rule]) => rule !== undefined)
        .map(([kind, rule]) => [
          kind,
          {
            enabled: rule!.enabled,
            threshold: rule!.threshold,
            windowMinutes: rule!.window_minutes,
          },
        ]),
    );
    const rules = await this.alerts.setRules(
      principal.tenantId,
      next,
      actorOf(principal, body.actor),
    );
    return { rules: wire(rules) };
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @People('approver')
  resolve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(resolveSchema)) body: z.infer<typeof resolveSchema>,
  ) {
    return this.alerts.resolve(principal.tenantId, id, actorOf(principal, body.actor));
  }
}

// Rules as the API shows them: a number only where the kind reads one.
function wire(rules: Awaited<ReturnType<AlertsService['rules']>>) {
  return Object.fromEntries(
    Object.entries(rules).map(([kind, r]) => [
      kind,
      {
        enabled: r.enabled,
        ...(r.threshold ? { threshold: r.threshold } : {}),
        ...(r.windowMinutes ? { window_minutes: r.windowMinutes } : {}),
      },
    ]),
  );
}
