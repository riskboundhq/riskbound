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
  UseGuards,
} from '@nestjs/common';
import { ForbiddenError, InvalidInputError } from '../../common/errors';
import { ZodPipe } from '../../common/zod.pipe';
import { ApiKeyGuard, CurrentPrincipal, People, Roles } from '../auth/api-key.guard';
import { actorOf, type Principal } from '../auth/api-keys.service';
import type { Person } from '../auth/dashboard-sso';
import {
  actorSchema,
  addPasskeySchema,
  addPersonSchema,
  forgotSchema,
  linkPasswordSchema,
  linkTokenSchema,
  myPasswordSchema,
  passwordSignInSchema,
  LOCAL_ISSUER,
  PEOPLE,
  peopleRuleSchema,
  setRoleSchema,
  signInSchema,
  type ActorBody,
  type AddPasskeyBody,
  type AddPerson,
  type Forgot,
  type LinkPassword,
  type LinkTokenBody,
  type MyPassword,
  type PasswordSignIn,
  type OpenedSession,
  type PeopleRule,
  type PeopleService,
  type SetRole,
  type SignInBody,
} from './people.service';

const actor = (principal: Principal, given: string | undefined) =>
  actorOf(principal, given ?? `admin key ${principal.keyId}`);

// What the dashboard needs to keep a person signed in. The tenant's id is
// left out: the session token says it.
export const opened = (s: OpenedSession) => ({
  token: s.token,
  expiresAt: s.expiresAt,
  person: {
    email: s.person.email,
    name: s.person.name,
    role: s.person.role,
  },
});

// Signing in with a passkey, and adding one with a link (docs/adr/0040).
// No key: these run before anyone is known. Each is safe to call by a
// stranger: a challenge is worth nothing without a passkey, and a link is a
// long random value that works once.
@Controller('v1/people')
export class PeopleSignInController {
  constructor(@Inject(PEOPLE) private readonly people: PeopleService) {}

  // What this server can do to sign a person in: a passkey needs the
  // dashboard's address, a password does not, and a forgotten password can
  // be mended by email only where the server has somewhere to hand a link.
  @Get('sign-in')
  state() {
    return {
      available: this.people.available,
      password: true,
      reset_by_email: this.people.canEmailLinks,
    };
  }

  // Signing in with an address and a password (docs/adr/0046).
  @Post('sign-in/password')
  @HttpCode(200)
  async signInWithPassword(
    @Body(new ZodPipe(passwordSignInSchema)) body: PasswordSignIn,
  ) {
    return opened(await this.people.signInWithPassword(body));
  }

  // Always answers the same, whether or not the address is known.
  @Post('password/forgot')
  @HttpCode(204)
  async forgot(@Body(new ZodPipe(forgotSchema)) body: Forgot) {
    await this.people.forgot(body);
  }

  // Sets a password with a link, and signs the person in.
  @Post('links/password')
  @HttpCode(200)
  async setWithLink(@Body(new ZodPipe(linkPasswordSchema)) body: LinkPassword) {
    return opened(await this.people.setPasswordWithLink(body));
  }

  @Post('sign-in/options')
  @HttpCode(200)
  signInOptions() {
    return this.people.signInOptions();
  }

  @Post('sign-in')
  @HttpCode(200)
  async signIn(@Body(new ZodPipe(signInSchema)) body: SignInBody) {
    return opened(await this.people.signIn(body));
  }

  @Post('links/look')
  @HttpCode(200)
  lookLink(@Body(new ZodPipe(linkTokenSchema)) body: LinkTokenBody) {
    return this.people.lookLink(body.link_token);
  }

  @Post('links/passkey-options')
  @HttpCode(200)
  addOptions(@Body(new ZodPipe(linkTokenSchema)) body: LinkTokenBody) {
    return this.people.addOptionsWithLink(body.link_token);
  }

  @Post('links/passkeys')
  @HttpCode(200)
  async add(@Body(new ZodPipe(addPasskeySchema)) body: AddPasskeyBody) {
    if (!body.link_token) throw new InvalidInputError('link_token is required');
    return opened(
      await this.people.addWithLink({ ...body, link_token: body.link_token }),
    );
  }
}

// The person behind a passkey session. An admin key, and a person signed in
// through an identity provider, have no passkeys here.
function local(principal: Principal): Person {
  if (principal.person?.issuer !== LOCAL_ISSUER) {
    throw new ForbiddenError(
      'not_a_person',
      'This is for a person signed in with a passkey or a password',
    );
  }
  return principal.person;
}

// The people of an organisation, for its admins, and a person's own
// passkeys (docs/adr/0040).
@Controller('v1/people')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class PeopleController {
  constructor(@Inject(PEOPLE) private readonly people: PeopleService) {}

  @Get()
  async list(@CurrentPrincipal() principal: Principal) {
    return { people: await this.people.list(principal.tenantId) };
  }

  @Post()
  add(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(addPersonSchema)) body: AddPerson,
  ) {
    return this.people.add(principal.tenantId, body, actor(principal, body.actor));
  }

  @Get('rule')
  rule(@CurrentPrincipal() principal: Principal) {
    return this.people.rule(principal.tenantId);
  }

  @Put('rule')
  setRule(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(peopleRuleSchema)) body: PeopleRule,
  ) {
    return this.people.setRule(principal, body.on, actor(principal, body.actor));
  }

  // The signed-in person and their own passkeys. Null for a key and for a
  // person signed in through an identity provider.
  @Get('me')
  async me(@CurrentPrincipal() principal: Principal) {
    return {
      person: principal.person
        ? await this.people.mine(principal.tenantId, principal.person)
        : null,
    };
  }

  @Post('me/passkey-options')
  @HttpCode(200)
  @People('viewer')
  myOptions(@CurrentPrincipal() principal: Principal) {
    return this.people.addOptionsSignedIn(principal.tenantId, local(principal));
  }

  @Post('me/passkeys')
  @HttpCode(200)
  @People('viewer')
  addMine(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(addPasskeySchema)) body: AddPasskeyBody,
  ) {
    return this.people.addSignedIn(principal.tenantId, local(principal), body);
  }

  // A signed-in person sets or changes their own password.
  @Post('me/password')
  @HttpCode(204)
  @People('viewer')
  async setMyPassword(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(myPasswordSchema)) body: MyPassword,
  ) {
    await this.people.setMyPassword(principal.tenantId, local(principal), body);
  }

  // A person removes one of their own passkeys. They are signed out.
  @Post('me/passkeys/:id/remove')
  @HttpCode(204)
  @People('viewer')
  async removeMine(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const person = local(principal);
    await this.people.removePasskey(
      principal.tenantId,
      id,
      actor(principal, undefined),
      person.subject,
    );
  }

  @Post('sign-out')
  @HttpCode(204)
  @People('viewer')
  async signOut(@CurrentPrincipal() principal: Principal) {
    if (principal.person?.issuer === LOCAL_ISSUER) {
      await this.people.signOut(principal.tenantId, principal.person.sessionId);
    }
  }

  @Post('passkeys/:id/remove')
  @HttpCode(204)
  async removePasskey(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(actorSchema)) body: ActorBody,
  ) {
    await this.people.removePasskey(principal.tenantId, id, actor(principal, body.actor));
  }

  @Post(':id/role')
  @HttpCode(204)
  async setRole(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(setRoleSchema)) body: SetRole,
  ) {
    await this.people.setRole(
      principal.tenantId,
      id,
      body.role,
      actor(principal, body.actor),
    );
  }

  @Post(':id/link')
  @HttpCode(200)
  newLink(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(actorSchema)) body: ActorBody,
  ) {
    return this.people.newLink(principal.tenantId, id, actor(principal, body.actor));
  }

  @Post(':id/remove')
  @HttpCode(204)
  async remove(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(actorSchema)) body: ActorBody,
  ) {
    await this.people.remove(principal.tenantId, id, actor(principal, body.actor));
  }
}
