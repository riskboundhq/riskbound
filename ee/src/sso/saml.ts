import { randomBytes } from 'node:crypto';
import {
  SAML,
  ValidateInResponseTo,
  type CacheProvider,
  type Profile,
} from '@node-saml/node-saml';
import { InvalidInputError, UnauthenticatedError } from '../../../src/common/errors';
import type { OidcIdentity } from './oidc';

// A SAML 2.0 service provider for dashboard sign-in (docs/adr/0016,
// addendum). XML signatures are easy to check wrongly, so the checking is
// done by @node-saml/node-saml and not by hand. This file says what must
// hold, and turns the answer into the same identity OpenID Connect gives.
//
// What is required of a response:
//   - the assertion is signed by the provider's key;
//   - it was issued by the provider the tenant named;
//   - it is for this service (the audience) and for this address (the
//     recipient, which this file checks itself);
//   - it answers the request this browser started (InResponseTo);
//   - it is within its time limits;
//   - it has not been accepted before.
// Sign-in started by the provider, with no request from us, is refused.

export interface SamlProviderConfig {
  // The provider's entity ID.
  idpIssuer: string;
  // Where the browser is sent to sign in.
  entryPoint: string;
  // The provider's signing certificate or public key, PEM.
  idpCert: string;
  // This service's entity ID, which the provider names as the audience.
  spEntityId: string;
}

// Remembers an accepted assertion until it expires. False when it was
// already there. Must be one atomic step, shared by every server.
export type RememberAssertion = (key: string, expiresAt: Date) => Promise<boolean>;

const CLOCK_SKEW_MS = 60_000;
// An assertion older than this is refused, whatever it says about itself.
const MAX_ASSERTION_AGE_MS = 10 * 60_000;

const PEM = /^-----BEGIN (CERTIFICATE|PUBLIC KEY)-----[A-Za-z0-9+/=\s]+-----END \1-----$/;

// The provider's certificate or public key, tidied. Refuses anything else,
// above all a private key: nothing secret belongs in these settings.
export function cleanIdpCert(pem: string): string {
  const trimmed = pem.trim().replace(/\r\n/g, '\n');
  if (/PRIVATE KEY/.test(trimmed)) {
    throw new InvalidInputError(
      'That is a private key. Give the identity provider’s public signing certificate',
    );
  }
  if (!PEM.test(trimmed)) {
    throw new InvalidInputError(
      'The signing certificate must be one PEM certificate or public key',
    );
  }
  return trimmed;
}

export class SamlClient {
  constructor(private readonly options: { requireHttps: boolean }) {}

  checkEntryPoint(entryPoint: string): void {
    let url: URL;
    try {
      url = new URL(entryPoint);
    } catch {
      throw new InvalidInputError('The SAML sign-in address is not a URL');
    }
    if (
      url.protocol !== 'https:' &&
      (this.options.requireHttps || url.protocol !== 'http:')
    ) {
      throw new InvalidInputError('The SAML sign-in address must use https');
    }
  }

  // Where to send the browser, and the id of the request, which the caller
  // keeps with the browser and gives back with the response.
  async authorizationUrl(
    provider: SamlProviderConfig,
    request: { state: string; callbackUrl: string },
  ): Promise<{ authorizationUrl: string; requestId: string }> {
    this.checkEntryPoint(provider.entryPoint);
    const requestId = `_${randomBytes(20).toString('hex')}`;
    const saml = this.build(provider, request.callbackUrl, {
      generateUniqueId: () => requestId,
      cacheProvider: noCache,
      validateInResponseTo: ValidateInResponseTo.never,
    });
    const authorizationUrl = await saml.getAuthorizeUrlAsync(request.state, {});
    return { authorizationUrl, requestId };
  }

  // Checks the provider's response and says who signed in.
  async signIn(
    provider: SamlProviderConfig,
    request: { samlResponse: string; requestId: string; callbackUrl: string },
    remember: RememberAssertion,
  ): Promise<OidcIdentity> {
    // The library asks its cache whether it issued the request a response
    // answers. This one knows exactly one request: the one this browser
    // started. Any other answer, or none, is refused.
    // The value is when the request was made, which the library compares
    // with its own limit. The caller holds a request for ten minutes at
    // most, so "now" is close enough and never lets a stale one through.
    const issued = new Date().toISOString();
    const cache: CacheProvider = {
      saveAsync: async () => null,
      getAsync: async (key) => (key === request.requestId ? issued : null),
      removeAsync: async () => null,
      consumeAsync: async (key) => (key === request.requestId ? issued : null),
      saveIfAbsentAsync: (key, _value, expiresAtMs) =>
        remember(key, new Date(expiresAtMs)),
    };
    const saml = this.build(provider, request.callbackUrl, {
      cacheProvider: cache,
      validateInResponseTo: ValidateInResponseTo.always,
      rejectReplayedAssertions: true,
    });

    let profile: Profile | null;
    try {
      ({ profile } = await saml.validatePostResponseAsync({
        SAMLResponse: request.samlResponse,
      }));
    } catch (err) {
      // The reason helps an admin set things up, and holds nothing secret.
      throw new UnauthenticatedError(
        `The SAML response was refused: ${(err as Error).message}`,
      );
    }
    if (!profile || !profile.nameID) {
      throw new UnauthenticatedError('The SAML response names no person');
    }
    // The library checks this when idpIssuer is set. It is checked again
    // here because everything after it trusts the issuer.
    if (profile.issuer !== provider.idpIssuer) {
      throw new UnauthenticatedError('The SAML response is from another issuer');
    }

    // The assertion must be meant for this address. This version of the
    // library only warns when it is not, so it is checked here, on the
    // assertion the signature covers.
    if (!bearerRecipients(profile).includes(request.callbackUrl)) {
      throw new UnauthenticatedError(
        'The SAML response was refused: the assertion is not addressed to this service',
      );
    }

    const email = firstString(profile, EMAIL_ATTRIBUTES) ?? asEmail(profile.nameID);
    return {
      issuer: provider.idpIssuer,
      subject: profile.nameID,
      email,
      // SAML has no "email verified" flag. The provider is the
      // organisation's own directory, and what it says about its people is
      // taken as checked.
      emailVerified: email !== null,
      name: firstString(profile, NAME_ATTRIBUTES) ?? fullName(profile),
      claims: attributesOf(profile),
    };
  }

  private build(
    provider: SamlProviderConfig,
    callbackUrl: string,
    extra: Partial<ConstructorParameters<typeof SAML>[0]>,
  ): SAML {
    return new SAML({
      entryPoint: provider.entryPoint,
      idpCert: provider.idpCert,
      idpIssuer: provider.idpIssuer,
      issuer: provider.spEntityId,
      audience: provider.spEntityId,
      callbackUrl,
      // The assertion carries the claims, so it must be signed. A provider
      // may sign the response around it as well, or not.
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false,
      acceptedClockSkewMs: CLOCK_SKEW_MS,
      maxAssertionAgeMs: MAX_ASSERTION_AGE_MS,
      // Leave how a person proves who they are to the provider.
      disableRequestedAuthnContext: true,
      // No encrypted assertions: there is no key here to decrypt them.
      ...extra,
    });
  }
}

// The Recipient of each bearer confirmation in the verified assertion.
function bearerRecipients(profile: Profile): string[] {
  type Node = { $?: Record<string, string>; [child: string]: unknown };
  const list = (value: unknown): Node[] =>
    Array.isArray(value) ? (value as Node[]) : [];
  const assertion = (profile.getAssertion?.() as { Assertion?: Node } | undefined)
    ?.Assertion;
  const out: string[] = [];
  for (const subject of list(assertion?.Subject)) {
    for (const confirmation of list(subject.SubjectConfirmation)) {
      if (confirmation.$?.Method !== 'urn:oasis:names:tc:SAML:2.0:cm:bearer') continue;
      for (const data of list(confirmation.SubjectConfirmationData)) {
        if (typeof data.$?.Recipient === 'string') out.push(data.$.Recipient);
      }
    }
  }
  return out;
}

const noCache: CacheProvider = {
  saveAsync: async () => null,
  getAsync: async () => null,
  removeAsync: async () => null,
};

const EMAIL_ATTRIBUTES = [
  'email',
  'mail',
  'emailAddress',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'urn:oid:0.9.2342.19200300.100.1.3',
];

const NAME_ATTRIBUTES = [
  'displayName',
  'name',
  'http://schemas.microsoft.com/identity/claims/displayname',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
  'urn:oid:2.16.840.1.113730.3.1.241',
];

const GIVEN = [
  'givenName',
  'firstName',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname',
];
const FAMILY = [
  'sn',
  'surname',
  'lastName',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname',
];

function firstString(profile: Profile, names: string[]): string | null {
  for (const name of names) {
    const value = profile[name];
    const one = Array.isArray(value) ? value[0] : value;
    if (typeof one === 'string' && one.trim()) return one.trim();
  }
  return null;
}

function fullName(profile: Profile): string | null {
  const parts = [firstString(profile, GIVEN), firstString(profile, FAMILY)].filter(
    Boolean,
  );
  return parts.length > 0 ? parts.join(' ') : null;
}

const asEmail = (value: string): string | null =>
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ? value : null;

// The attributes of the assertion, by name, for the role mapping to read.
// The library's own fields and functions are left out.
function attributesOf(profile: Profile): Record<string, unknown> {
  const skip = new Set([
    'issuer',
    'sessionIndex',
    'nameID',
    'nameIDFormat',
    'nameQualifier',
    'spNameQualifier',
    'ID',
    'attributes',
  ]);
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(profile)) {
    if (!skip.has(name) && typeof value !== 'function') out[name] = value;
  }
  return out;
}
