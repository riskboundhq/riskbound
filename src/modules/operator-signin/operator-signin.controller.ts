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
} from '@nestjs/common';
import { ZodPipe } from '../../common/zod.pipe';
import { INVITES, type InvitesService } from '../waitlist/invites.service';
import {
  addPasskeySchema,
  createLinkSchema,
  findPasskeySchema,
  OPERATOR_SIGNIN,
  signInSchema,
  tokenSchema,
  type AddPasskey,
  type CreateLink,
  type FindPasskey,
  type OperatorSignInService,
  type SignIn,
  type TokenBody,
} from './operator-signin.service';

// Sign-in to the operator's console with passkeys (docs/adr/0036). Every
// route needs the operator key, which the console holds on its server: a
// person's browser never calls these. Tokens travel in the body, never in
// the address, so they stay out of access logs.
@Controller('v1/operator')
export class OperatorSignInController {
  constructor(
    @Inject(INVITES) private readonly invites: InvitesService,
    @Inject(OPERATOR_SIGNIN) private readonly signin: OperatorSignInService,
  ) {}

  @Post('passkey-links')
  @HttpCode(201)
  async createLink(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(createLinkSchema)) body: CreateLink,
  ) {
    this.invites.requireOperator(authorization);
    return this.signin.createLink(body);
  }

  @Post('passkey-links/look')
  @HttpCode(200)
  async lookLink(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(tokenSchema)) body: TokenBody,
  ) {
    this.invites.requireOperator(authorization);
    return this.signin.lookLink(body.token);
  }

  @Get('passkeys')
  async passkeys(@Headers('authorization') authorization?: string) {
    this.invites.requireOperator(authorization);
    return { passkeys: await this.signin.passkeys() };
  }

  @Post('passkeys')
  @HttpCode(201)
  async addPasskey(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(addPasskeySchema)) body: AddPasskey,
  ) {
    this.invites.requireOperator(authorization);
    return this.signin.addPasskey(body);
  }

  @Post('passkeys/find')
  @HttpCode(200)
  async findPasskey(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(findPasskeySchema)) body: FindPasskey,
  ) {
    this.invites.requireOperator(authorization);
    return this.signin.findPasskey(body);
  }

  @Post('passkeys/:id/remove')
  @HttpCode(200)
  async removePasskey(
    @Headers('authorization') authorization: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    this.invites.requireOperator(authorization);
    await this.signin.removePasskey(id);
    return { ok: true };
  }

  @Post('sessions')
  @HttpCode(201)
  async signIn(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(signInSchema)) body: SignIn,
  ) {
    this.invites.requireOperator(authorization);
    return this.signin.signIn(body);
  }

  @Post('sessions/look')
  @HttpCode(200)
  async session(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(tokenSchema)) body: TokenBody,
  ) {
    this.invites.requireOperator(authorization);
    return this.signin.session(body.token);
  }

  @Post('sessions/end')
  @HttpCode(200)
  async endSession(
    @Headers('authorization') authorization: string | undefined,
    @Body(new ZodPipe(tokenSchema)) body: TokenBody,
  ) {
    this.invites.requireOperator(authorization);
    await this.signin.endSession(body.token);
    return { ok: true };
  }
}
