import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../../src/common/zod.pipe';
import {
  ApiKeyGuard,
  CurrentPrincipal,
  Roles,
} from '../../../src/modules/auth/api-key.guard';
import { actorOf, type Principal } from '../../../src/modules/auth/api-keys.service';
import { SSO, SsoService } from './sso.service';

const settingsSchema = z.object({
  login_name: z
    .string()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9][a-z0-9-]*$/i, 'Use letters, digits and -'),
  issuer: z.string().url().max(500),
  client_id: z.string().min(1).max(500),
  // The name of the secret in SSO_CLIENT_SECRETS, never the secret. Leave
  // it out for a public client.
  client_secret_name: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,100}$/)
    .nullable()
    .optional(),
  allowed_domains: z
    .array(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'A domain, such as example.com'))
    .max(50)
    .default([]),
  require_sso: z.boolean().default(false),
  actor: z.string().min(1).max(200),
});

// Admin routes: how this tenant's people sign in with SSO. Every change is
// an event.
@Controller('v1/sso')
@UseGuards(ApiKeyGuard)
@Roles('admin')
export class SsoController {
  constructor(@Inject(SSO) private readonly sso: SsoService) {}

  @Get()
  settings(@CurrentPrincipal() principal: Principal) {
    return this.sso.settings(principal.tenantId);
  }

  @Put('settings')
  setSettings(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodPipe(settingsSchema)) body: z.infer<typeof settingsSchema>,
  ) {
    return this.sso.setSettings(
      principal.tenantId,
      {
        loginName: body.login_name,
        issuer: body.issuer,
        clientId: body.client_id,
        clientSecretName: body.client_secret_name ?? null,
        allowedDomains: body.allowed_domains,
        requireSso: body.require_sso,
      },
      actorOf(principal, body.actor),
    );
  }

  // Ends the caller's own SSO session. A key has no session to end.
  @Post('sign-out')
  @HttpCode(200)
  async signOut(@CurrentPrincipal() principal: Principal) {
    if (principal.person) {
      await this.sso.signOut(principal.tenantId, principal.person.sessionId);
    }
    return { signedOut: Boolean(principal.person) };
  }
}

const opaque = z.string().min(43).max(128);

const startSchema = z.object({
  organisation: z.string().min(1).max(60),
  redirect_uri: z.string().url(),
  state: opaque,
  nonce: opaque,
  code_challenge: opaque,
});

const finishSchema = z.object({
  organisation: z.string().min(1).max(60),
  code: z.string().min(1).max(4000),
  code_verifier: opaque,
  redirect_uri: z.string().url(),
  nonce: opaque,
});

// The two sign-in steps. No key: the person has none yet. The dashboard
// calls them from its server, never the browser.
@Controller('v1/sso/sign-in')
export class SsoSignInController {
  constructor(@Inject(SSO) private readonly sso: SsoService) {}

  @Post('start')
  @HttpCode(200)
  start(@Body(new ZodPipe(startSchema)) body: z.infer<typeof startSchema>) {
    return this.sso.start({
      loginName: body.organisation,
      redirectUri: body.redirect_uri,
      state: body.state,
      nonce: body.nonce,
      codeChallenge: body.code_challenge,
    });
  }

  @Post('finish')
  @HttpCode(200)
  finish(@Body(new ZodPipe(finishSchema)) body: z.infer<typeof finishSchema>) {
    return this.sso.finish({
      loginName: body.organisation,
      code: body.code,
      codeVerifier: body.code_verifier,
      redirectUri: body.redirect_uri,
      nonce: body.nonce,
    });
  }
}
