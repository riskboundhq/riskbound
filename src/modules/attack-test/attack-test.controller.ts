import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import {
  ATTACK_TEST,
  AttackTestService,
  listSchema,
  publishSchema,
} from './attack-test.service';

const runSchema = z.object({ actor: z.string().min(1).max(200).optional() });

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

// Known attacks, tried against an organisation's own live policy and setup
// (docs/adr/0039).
@Controller('v1/attack-tests')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class AttackTestController {
  constructor(@Inject(ATTACK_TEST) private readonly tests: AttackTestService) {}

  // Runs the pack now. It asks the policy and reads settings; it changes
  // nothing and calls no tool.
  @Post()
  @HttpCode(201)
  run(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(runSchema)) body: z.infer<typeof runSchema>,
  ) {
    return this.tests.run(principal.tenantId, actor(principal, body.actor));
  }

  @Get()
  async list(@CurrentPrincipal() principal: Principal) {
    return { tests: await this.tests.list(principal.tenantId) };
  }

  @Get(':id')
  get(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.tests.get(principal.tenantId, id);
  }

  // Makes one report readable by anyone who holds its link.
  @Post(':id/publish')
  @HttpCode(200)
  publish(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(publishSchema)) body: z.infer<typeof publishSchema>,
  ) {
    return this.tests.publish(principal.tenantId, id, {
      name: body.name,
      actor: actor(principal, body.actor),
    });
  }

  // Puts a published report in the public list, or takes it out.
  @Post(':id/list')
  @HttpCode(200)
  setListed(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(listSchema)) body: z.infer<typeof listSchema>,
  ) {
    return this.tests.setListed(principal.tenantId, id, {
      on: body.on,
      actor: actor(principal, body.actor),
    });
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  unpublish(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.tests.unpublish(principal.tenantId, id);
  }
}

// A published report. No key: the link is what lets someone read it, and it
// shows only what the organisation chose to show.
@Controller('v1/verified')
export class VerifiedController {
  constructor(@Inject(ATTACK_TEST) private readonly tests: AttackTestService) {}

  // The reports their organisations chose to list.
  @Get()
  listed() {
    return this.tests.listed();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.tests.published(id);
  }
}
