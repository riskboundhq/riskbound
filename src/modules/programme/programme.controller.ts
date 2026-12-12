import {
  Body,
  Controller,
  Get,
  Headers,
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
import { INVITES, type InvitesService } from '../waitlist/invites.service';
import {
  claimSchema,
  decideSchema,
  enrolSchema,
  PROGRAMME,
  type Decide,
  type Enrol,
  type OpenClaim,
  type ProgrammeService,
} from './programme.service';

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

const actorSchema = z.object({ actor: z.string().trim().min(1).max(120).optional() });
const operatorActorSchema = z.object({ actor: z.string().trim().min(1).max(120) });

// The cover programme (docs/adr/0052), for an organisation's admins.
@Controller('v1/programme')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class ProgrammeController {
  constructor(@Inject(PROGRAMME) private readonly programme: ProgrammeService) {}

  @Get()
  status(@CurrentPrincipal() principal: Principal) {
    return this.programme.status(principal.tenantId);
  }

  @Post('enrol')
  @HttpCode(200)
  enrol(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(enrolSchema)) body: Enrol,
  ) {
    return this.programme.enrol(principal, body, actor(principal, body.actor));
  }

  @Post('leave')
  @HttpCode(200)
  leave(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(actorSchema)) body: z.infer<typeof actorSchema>,
  ) {
    return this.programme.leave(principal.tenantId, actor(principal, body.actor));
  }

  @Post('claims')
  @HttpCode(201)
  claim(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(claimSchema)) body: OpenClaim,
  ) {
    return this.programme.claim(principal.tenantId, body, actor(principal, body.actor));
  }

  @Post('claims/:id/withdraw')
  @HttpCode(200)
  withdraw(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(actorSchema)) body: z.infer<typeof actorSchema>,
  ) {
    return this.programme.withdraw(principal.tenantId, id, actor(principal, body.actor));
  }
}

// For the person who runs a hosted Riskbound: the queue of claims, and
// recording what the provider decided. Needs the operator key.
@Controller('v1/operator/programme')
export class ProgrammeOperatorController {
  constructor(
    @Inject(INVITES) private readonly invites: InvitesService,
    @Inject(PROGRAMME) private readonly programme: ProgrammeService,
  ) {}

  @Get('claims')
  queue(@Headers('authorization') authorization: string | undefined) {
    this.invites.requireOperator(authorization);
    return this.programme.queue();
  }

  @Post('claims/:tenant/:id/decide')
  @HttpCode(200)
  decide(
    @Headers('authorization') authorization: string | undefined,
    @Param('tenant', ParseUUIDPipe) tenant: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(decideSchema)) body: Decide,
  ) {
    this.invites.requireOperator(authorization);
    return this.programme.decide(tenant, id, body);
  }

  @Post('claims/:tenant/:id/paid')
  @HttpCode(200)
  paid(
    @Headers('authorization') authorization: string | undefined,
    @Param('tenant', ParseUUIDPipe) tenant: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(operatorActorSchema)) body: z.infer<typeof operatorActorSchema>,
  ) {
    this.invites.requireOperator(authorization);
    return this.programme.paid(tenant, id, body.actor);
  }
}
