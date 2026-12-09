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
  People,
  Roles,
} from '../../../src/modules/auth/api-key.guard';
import { PERSON_ROLES } from '../../../src/modules/auth/dashboard-sso';
import { actorOf, type Principal } from '../../../src/modules/auth/api-keys.service';
import { SSO, SsoService } from './sso.service';
import { boundedArray } from '../../../src/common/bounded-array';

const roleValues = boundedArray(z.string().min(1).max(200), { max: 50 });

const settingsSchema = z.object({
  login_name: z
    .string()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9][a-z0-9-]*$/i, 'Use letters, digits and -'),
  // For OpenID Connect, the issuer URL. For SAML, the identity provider's
  // entity ID, which is often but not always a URL.
  issuer: z.string().min(1).max(500),
  // For OpenID Connect, the client id. For SAML, this service's own
  // entity ID, which the provider names as the audience.
  client_id: z.string().min(1).max(500),
  protocol: z.enum(['oidc', 'saml']).default('oidc'),
  // SAML only: where the browser is sent to sign in, and the provider's
  // signing certificate or public key as PEM. Never a private key.
  saml_entry_point: z.string().url().max(1000).nullable().optional(),
  saml_idp_cert: z.string().max(20_000).nullable().optional(),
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
  // Roles for people. The claim of the ID token that lists a person's
  // groups, and the values of it that give each role.
  role_claim: z
    .string()
    .regex(/^[A-Za-z0-9_:.\/-]{1,200}$/)
    .optional(),
  role_map: z
    .object({
      admin: roleValues.optional(),
      approver: roleValues.optional(),
      viewer: roleValues.optional(),
    })
    .strict()
    .optional(),
  // The role for a person no group matches. Null: they may not sign in.
  default_role: z.enum(PERSON_ROLES).nullable().optional(),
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
        roleClaim: body.role_claim,
        roleMap: body.role_map,
        defaultRole: body.default_role,
        protocol: body.protocol,
        samlEntryPoint: body.saml_entry_point,
        samlIdpCert: body.saml_idp_cert,
      },
      actorOf(principal, body.actor),
    );
  }

  // Ends the caller's own SSO session. A key has no session to end.
  // Anyone signed in may sign out.
  @People('viewer')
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
  // Where a SAML provider posts its answer, for an organisation that
  // signs in with SAML.
  saml_redirect_uri: z.string().url().optional(),
});

const finishSamlSchema = z.object({
  organisation: z.string().min(1).max(60),
  // The SAMLResponse form field, base64, as the provider posted it.
  saml_response: z.string().min(1).max(400_000),
  // The id of the request this browser started, from `start`.
  request_id: z.string().min(1).max(100),
  redirect_uri: z.string().url(),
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
      samlRedirectUri: body.saml_redirect_uri,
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

  @Post('saml/finish')
  @HttpCode(200)
  finishSaml(
    @Body(new ZodPipe(finishSamlSchema)) body: z.infer<typeof finishSamlSchema>,
  ) {
    return this.sso.finishSaml({
      loginName: body.organisation,
      samlResponse: body.saml_response,
      requestId: body.request_id,
      redirectUri: body.redirect_uri,
    });
  }
}
