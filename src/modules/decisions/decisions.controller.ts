import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import type { Principal } from '../auth/api-keys.service';
import { USAGE, type UsageService } from '../usage/usage.service';
import { EXPOSURE_KINDS } from '../exposure/exposure';
import { DECISIONS, DecisionsService } from './decisions.service';

const decideSchema = z.object({
  agent: z.string().min(1).max(120),
  tool: z.string().min(1).max(120),
  params: z.record(z.unknown()).default({}),
  dry_run_supported: z.boolean().default(false),
  idempotency_key: z.string().min(8).max(200).optional(),
  // How the request arrived. Optional, so older clients keep working.
  // 'gateway' is accepted only from a gateway key (docs/adr/0012).
  via: z.enum(['sdk', 'gateway']).optional(),
  // What the action exposes, when the caller knows: a customer, the
  // public, money or data (docs/adr/0047). Left out, it is read from the
  // tool's name.
  exposure: z.array(z.enum(EXPOSURE_KINDS)).max(EXPOSURE_KINDS.length).optional(),
  // Extra text to screen with the action, by name, such as a model's input
  // or output. Read and hashed, never stored (docs/adr/0027).
  screen: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(50_000))
    .refine((r) => Object.keys(r).length <= 8, 'at most 8 texts')
    .optional(),
  // The run and step this action belongs to, when the caller keeps a trace
  // (docs/adr/0029).
  run_id: z.string().uuid().optional(),
  step_id: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  // The passport of an outside agent this action is for, and where it was
  // shown (docs/adr/0041). Checked again before the policy reads it.
  passport: z
    .object({
      token: z.string().min(20).max(12_000),
      audience: z.string().trim().min(3).max(300).optional(),
    })
    .optional(),
});

const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.date().optional(),
  outcome: z.enum(['allow', 'ask_human', 'dry_run', 'block']).optional(),
  // Only decisions that expose this: a customer, the public, money or data.
  exposure: z.enum(EXPOSURE_KINDS).optional(),
});

const resultSchema = z.object({
  status: z.enum(['executed', 'failed']),
  detail: z.string().max(2000).optional(),
});

@Controller('v1/decisions')
@UseGuards(ApiKeyGuard)
export class DecisionsController {
  constructor(
    @Inject(DECISIONS) private readonly decisions: DecisionsService,
    @Inject(USAGE) private readonly usage: UsageService,
  ) {}

  // Ask before acting. The answer is one of four outcomes.
  @Post()
  @HttpCode(200)
  async decide(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(decideSchema)) body: z.infer<typeof decideSchema>,
  ) {
    // On a hosted service with a monthly allowance, a request past it is
    // refused before anything is decided (docs/adr/0024).
    await this.usage.admit(principal.tenantId);
    return this.decisions.decide(
      principal.tenantId,
      {
        agent: body.agent,
        tool: body.tool,
        params: body.params,
        dryRunSupported: body.dry_run_supported,
        idempotencyKey: body.idempotency_key,
        via: body.via,
        screen: body.screen,
        exposure: body.exposure,
        runId: body.run_id,
        stepId: body.step_id,
        passport: body.passport,
      },
      principal,
    );
  }

  // The decision log, newest first. Admin only: an agent key sees one
  // decision at a time, never the whole tenant's history.
  @Get()
  @Roles('admin')
  list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listSchema)) query: z.infer<typeof listSchema>,
  ) {
    return this.decisions.listRecent(principal.tenantId, query);
  }

  // The SDK polls this while an approval is pending.
  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.decisions.get(principal.tenantId, id, principal);
  }

  @Post(':id/result')
  @HttpCode(200)
  result(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(resultSchema)) body: z.infer<typeof resultSchema>,
  ) {
    return this.decisions.reportResult(principal.tenantId, id, body, principal);
  }
}
