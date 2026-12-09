import {
  Body,
  Controller,
  Get,
  Put,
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
import { actorOf, type Principal } from '../auth/api-keys.service';
import { STEP_KINDS } from './steps';
import { TRACES, TracesService } from './traces.service';
import { boundedArray } from '../../common/bounded-array';

const stepId = z.string().regex(/^[0-9a-f]{16}$/, 'must be 16 hex characters');

const stepSchema = z.object({
  id: stepId,
  parent_id: stepId.nullish(),
  seq: z.number().int().min(0).max(1_000_000),
  kind: z.enum(STEP_KINDS),
  name: z.string().min(1).max(120),
  status: z.enum(['ok', 'error']),
  started_at: z.coerce.date(),
  ended_at: z.coerce.date(),
  attrs: z.record(z.unknown()).default({}),
  // A text the step read or wrote: its name, length and SHA-256, and
  // optionally the text (docs/adr/0029).
  io: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
        chars: z.number().int().min(0).max(1_000_000_000),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        // The text itself, to be screened, and kept only if the tenant
        // stores text. Up to 16,000 characters: cut a longer one short.
        text: z.string().max(40_000).optional(),
      }),
    )
    .max(8)
    .default([]),
});

const ingestSchema = z.object({
  run: z.object({
    id: z.string().uuid(),
    agent: z.string().min(1).max(120),
    name: z.string().max(120).nullish(),
    started_at: z.coerce.date(),
  }),
  steps: boundedArray(stepSchema, { max: 100 }).default([]),
  end: z.object({ status: z.enum(['ok', 'error']) }).optional(),
  content: z.enum(['screen', 'store']).optional(),
});

const settingsSchema = z.object({
  content_mode: z.enum(['none', 'store']),
  content_retention_days: z.number().int().min(1).max(30).default(7),
  actor: z.string().min(1).max(120).default('admin key'),
});

const endSchema = z.object({ status: z.enum(['ok', 'error']).default('ok') });

const listSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.date().optional(),
  agent: z.string().min(1).max(120).optional(),
});

// Traces: the steps of an agent run. Any key writes, as with decisions,
// and only an admin reads. See docs/adr/0029.
@Controller('v1/runs')
@UseGuards(ApiKeyGuard)
export class TracesController {
  constructor(@Inject(TRACES) private readonly traces: TracesService) {}

  // Steps of a run, in batches. Answers 202: the steps are a record, and
  // the caller does not wait on them to act.
  @Post('steps')
  @HttpCode(202)
  ingest(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(ingestSchema)) body: z.infer<typeof ingestSchema>,
  ) {
    return this.traces.ingest(
      principal.tenantId,
      {
        run: {
          id: body.run.id,
          agent: body.run.agent,
          name: body.run.name,
          startedAt: body.run.started_at,
        },
        steps: body.steps.map((s) => ({
          id: s.id,
          parentId: s.parent_id,
          seq: s.seq,
          kind: s.kind,
          name: s.name,
          status: s.status,
          startedAt: s.started_at,
          endedAt: s.ended_at,
          attrs: s.attrs,
          io: s.io,
        })),
        end: body.end,
        content: body.content,
      },
      principal,
    );
  }

  @Post(':id/end')
  @HttpCode(200)
  end(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(endSchema)) body: z.infer<typeof endSchema>,
  ) {
    return this.traces.end(principal.tenantId, id, body.status, principal);
  }

  @Get()
  @Roles('admin')
  list(
    @CurrentPrincipal() principal: Principal,
    @Query(new ZodPipe(listSchema)) query: z.infer<typeof listSchema>,
  ) {
    return this.traces.list(principal.tenantId, query);
  }

  // Whether this tenant keeps the text of its traces. Declared before the
  // routes that take an id.
  @Get('settings')
  @Roles('admin')
  settings(@CurrentPrincipal() principal: Principal) {
    return this.traces.settings(principal.tenantId);
  }

  @Put('settings')
  @Roles('admin')
  setSettings(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(settingsSchema)) body: z.infer<typeof settingsSchema>,
  ) {
    return this.traces.setSettings(
      principal.tenantId,
      {
        contentMode: body.content_mode,
        contentRetentionDays: body.content_retention_days,
      },
      actorOf(principal, body.actor),
    );
  }

  // The text kept for a run. Its own route, so listing and opening a run
  // never carries text by accident.
  @Get(':id/content')
  @Roles('admin')
  content(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.traces.content(
      principal.tenantId,
      id,
      actorOf(principal, `admin key ${principal.keyId}`),
    );
  }

  @Get(':id')
  @Roles('admin')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.traces.get(principal.tenantId, id);
  }

  @Get(':id/verify')
  @Roles('admin')
  verify(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.traces.verify(principal.tenantId, id);
  }
}
