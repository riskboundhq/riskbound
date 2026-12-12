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
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import {
  acceptInviteSchema,
  createInviteSchema,
  INVITES,
  type AcceptInvite,
  type CreateInvite,
  type InvitesService,
} from './invites.service';
import { LOSSES, windowSchema, type LossesService } from '../losses/losses.service';
import { opened } from '../people/people.controller';
import { PEOPLE, type PeopleService } from '../people/people.service';
import {
  setLimitSchema,
  USAGE,
  type SetLimit,
  type UsageService,
} from '../usage/usage.service';

// For the person who runs a hosted Riskbound. Needs the operator key, not a
// tenant's key: the waitlist belongs to no tenant.
@Controller('v1/operator')
export class OperatorController {
  constructor(
    @Inject(INVITES) private readonly invites: InvitesService,
    @Inject(USAGE) private readonly usage: UsageService,
    @Inject(LOSSES) private readonly losses: LossesService,
  ) {}

  // The pooled benchmark, for the operator to publish (docs/adr/0043): the
  // middle and the quartiles of each ratio across organisations that opted
  // in. Never a figure fewer than five organisations stand behind, and never
  // anything about one organisation.
  @Get('benchmark')
  async benchmark(
    @Headers('authorization') authorization: string | undefined,
    @Query(new ZodPipe(windowSchema)) query: z.infer<typeof windowSchema>,
  ) {
    this.invites.requireOperator(authorization);
    return {
      windowDays: query.window_days,
      pooled: await this.losses.pooled(query.window_days),
    };
  }

  // Every tenant with this month's usage and its limit (docs/adr/0025).
  @Get('tenants')
  async tenants(@Headers('authorization') authorization?: string) {
    this.invites.requireOperator(authorization);
    return { tenants: await this.usage.tenants() };
  }

  // Day-by-day sign-ups, tenants made and checked actions (docs/adr/0026).
  @Get('activity')
  async activity(@Headers('authorization') authorization?: string) {
    this.invites.requireOperator(authorization);
    return { daily: await this.usage.daily() };
  }

  @Post('tenants/:id/limit')
  @HttpCode(200)
  async setLimit(
    @Headers('authorization') authorization: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(setLimitSchema)) body: SetLimit,
  ) {
    this.invites.requireOperator(authorization);
    await this.usage.setLimit(id, body);
    return { ok: true };
  }

  @Get('waitlist')
  async waitlist(@Headers('authorization') authorization?: string) {
    this.invites.requireOperator(authorization);
    return { signups: await this.invites.waitlist() };
  }

  @Post('invites')
  @HttpCode(201)
  async invite(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(createInviteSchema)) body: CreateInvite,
  ) {
    this.invites.requireOperator(authorization);
    return this.invites.create(body);
  }
}

// For the invited person. No key: the token in the link is the proof.
@Controller('v1/invites')
export class InvitesController {
  constructor(
    @Inject(INVITES) private readonly invites: InvitesService,
    @Inject(USAGE) private readonly usage: UsageService,
    @Inject(PEOPLE) private readonly people: PeopleService,
  ) {}

  @Get(':token')
  look(@Param('token') token: string) {
    return this.invites.look(token);
  }

  @Post(':token/accept')
  @HttpCode(201)
  async accept(
    @Param('token') token: string,
    @Body(new ZodPipe(acceptInviteSchema)) body: AcceptInvite,
  ) {
    // Checked before anything is made, so a refused password leaves no
    // organisation behind.
    if (body.person) {
      const invite = await this.invites.look(token);
      this.people.passwordAllowed(body.person.password, invite.email);
    }
    const made = await this.invites.accept(token, body);
    // The person who made it becomes its first admin and is signed in, so
    // nobody has to sign in with the admin key (docs/adr/0046).
    const session = body.person
      ? opened(await this.people.addFirst(made.tenant_id, made.email, body.person))
      : null;
    // Tell the operator's receiver, which can welcome the person. The admin
    // key is never part of it.
    this.usage.notify({
      type: 'tenant.created',
      tenant_id: made.tenant_id,
      name: body.organisation,
      contact_email: made.email,
    });
    return { tenant_id: made.tenant_id, admin_key: made.admin_key, session };
  }
}
