import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import {
  acceptInviteSchema,
  createInviteSchema,
  INVITES,
  type AcceptInvite,
  type CreateInvite,
  type InvitesService,
} from './invites.service';

// For the person who runs a hosted Riskbound. Needs the operator key, not a
// tenant's key: the waitlist belongs to no tenant.
@Controller('v1/operator')
export class OperatorController {
  constructor(@Inject(INVITES) private readonly invites: InvitesService) {}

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
  constructor(@Inject(INVITES) private readonly invites: InvitesService) {}

  @Get(':token')
  look(@Param('token') token: string) {
    return this.invites.look(token);
  }

  @Post(':token/accept')
  @HttpCode(201)
  accept(
    @Param('token') token: string,
    @Body(new ZodPipe(acceptInviteSchema)) body: AcceptInvite,
  ) {
    return this.invites.accept(token, body);
  }
}
