import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, People, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import { POLICY_STORE, PolicyStore } from './policy.store';
import { POLICY_REPLAY, PolicyReplayService } from './replay';

const createSchema = z.object({
  source: z.string().min(1).max(100_000),
  note: z.string().max(500).optional(),
});

const activateSchema = z.object({ actor: z.string().min(1).max(200) });

const simulateSchema = z.object({
  source: z.string().min(1).max(100_000).optional(),
  agent: z.string().min(1).max(120),
  tool: z.string().min(1).max(120),
  params: z.record(z.unknown()).default({}),
  dry_run_supported: z.boolean().default(false),
  spent_today_minor: z.number().int().nonnegative().default(0),
  // What the run has used so far, to try a rule that reads context.run.
  run: z
    .object({
      actions: z.number().int().nonnegative().default(0),
      spent_minor: z.number().int().nonnegative().default(0),
      minutes: z.number().int().nonnegative().default(0),
    })
    .optional(),
});

const replaySchema = z
  .object({
    source: z.string().min(1).max(100_000).optional(),
    version: z.number().int().positive().optional(),
    days: z.number().int().min(1).max(90).default(7),
    agent: z.string().min(1).max(120).optional(),
    tool: z.string().min(1).max(120).optional(),
  })
  .refine((b) => (b.source === undefined) !== (b.version === undefined), {
    message: 'Send either source, a draft to try, or version, a stored one',
  });

@Controller('v1')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class PolicyController {
  constructor(
    @Inject(POLICY_STORE) private readonly policies: PolicyStore,
    @Inject(POLICY_REPLAY) private readonly replays: PolicyReplayService,
  ) {}

  // Stores a new version. It is checked for syntax and is not live yet.
  @Post('policies')
  create(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>,
  ) {
    return this.policies.create(principal.tenantId, body.source, body.note);
  }

  @Get('policies')
  list(@CurrentPrincipal() principal: Principal) {
    return this.policies.list(principal.tenantId);
  }

  // Tries one request against a draft and the live policy. Records nothing.
  // A simulation records nothing, so anyone who may read may run one.
  @People('viewer')
  @Post('policies/simulate')
  @HttpCode(200)
  simulate(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(simulateSchema)) body: z.infer<typeof simulateSchema>,
  ) {
    return this.policies.simulate(principal.tenantId, {
      source: body.source,
      agent: body.agent,
      tool: body.tool,
      params: body.params,
      dryRunSupported: body.dry_run_supported,
      spentTodayMinor: body.spent_today_minor,
      run: body.run,
    });
  }

  // What a draft, or a stored version, would have decided for the actions
  // of the last days. Reads the decision log and records nothing, so
  // anyone who may read may run one (docs/adr/0031).
  @People('viewer')
  @Post('policies/replay')
  @HttpCode(200)
  replay(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(replaySchema)) body: z.infer<typeof replaySchema>,
  ) {
    return this.replays.replay(principal.tenantId, body);
  }

  // One version in full, including its text.
  @Get('policies/:version')
  getVersion(
    @CurrentPrincipal() principal: Principal,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.policies.getVersion(principal.tenantId, version);
  }

  // Makes one version live. Recorded as an event.
  @Post('policies/:version/activate')
  @HttpCode(200)
  activate(
    @CurrentPrincipal() principal: Principal,
    @Param('version', ParseIntPipe) version: number,
    @Body(new ZodPipe(activateSchema)) body: z.infer<typeof activateSchema>,
  ) {
    return this.policies.activate(
      principal.tenantId,
      version,
      actorOf(principal, body.actor),
    );
  }
}
