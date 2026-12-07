import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';

// A SAML 2.0 identity provider for tests and for trying sign-in by hand.
// It signs real assertions with its own key, so the service provider's
// checks run for real. It is not a real provider: no passwords, and a page
// of links to sign in as any of its users. Never run it where a real
// person could reach it.

export interface MockSamlUser {
  // The NameID, and the email when it looks like one.
  nameId: string;
  attributes?: Record<string, string | string[]>;
}

export interface MockSamlResponseOptions {
  user: MockSamlUser;
  // The id of the request this answers. Null for a response nobody asked
  // for (provider-initiated sign-in).
  requestId: string | null;
  // Where the response is posted: the service provider's address.
  acsUrl: string;
  // The service provider's entity ID.
  audience: string;
  // Changes for tests that try what a service provider must refuse.
  issuer?: string;
  recipient?: string;
  notOnOrAfter?: Date;
  issuedAt?: Date;
  sign?: boolean;
  signWith?: KeyObject;
  // Changes the XML after it is signed.
  tamper?: (xml: string) => string;
}

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const id = () => `_${randomBytes(16).toString('hex')}`;

export class MockSamlProvider {
  readonly entityId: string;
  private readonly privateKey: KeyObject;
  readonly publicKeyPem: string;
  private server: Server | null = null;
  private port: number;

  constructor(
    private readonly options: {
      users: MockSamlUser[];
      entityId?: string;
      port?: number;
    },
  ) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.privateKey = pair.privateKey;
    this.publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    this.entityId = options.entityId ?? 'https://idp.test/saml';
    this.port = options.port ?? 0;
  }

  // Where a browser is sent to sign in. Real only after start().
  get entryPoint(): string {
    return `http://127.0.0.1:${this.port}/sso`;
  }

  // The SAMLResponse form field, base64, for one sign-in.
  response(o: MockSamlResponseOptions): string {
    const now = o.issuedAt ?? new Date();
    const until = o.notOnOrAfter ?? new Date(now.getTime() + 5 * 60_000);
    const issuer = esc(o.issuer ?? this.entityId);
    const inResponseTo = o.requestId ? ` InResponseTo="${esc(o.requestId)}"` : '';
    const attributes = Object.entries(o.user.attributes ?? {})
      .map(([name, value]) => {
        const values = (Array.isArray(value) ? value : [value])
          .map((v) => `<saml:AttributeValue>${esc(v)}</saml:AttributeValue>`)
          .join('');
        return `<saml:Attribute Name="${esc(name)}">${values}</saml:Attribute>`;
      })
      .join('');
    const xml =
      `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id()}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${esc(o.acsUrl)}"${inResponseTo}>` +
      `<saml:Issuer>${issuer}</saml:Issuer>` +
      `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
      `<saml:Assertion ID="${id()}" Version="2.0" IssueInstant="${now.toISOString()}">` +
      `<saml:Issuer>${issuer}</saml:Issuer>` +
      `<saml:Subject>` +
      `<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${esc(o.user.nameId)}</saml:NameID>` +
      `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
      `<saml:SubjectConfirmationData NotOnOrAfter="${until.toISOString()}" Recipient="${esc(o.recipient ?? o.acsUrl)}"${inResponseTo}/>` +
      `</saml:SubjectConfirmation>` +
      `</saml:Subject>` +
      `<saml:Conditions NotBefore="${new Date(now.getTime() - 60_000).toISOString()}" NotOnOrAfter="${until.toISOString()}">` +
      `<saml:AudienceRestriction><saml:Audience>${esc(o.audience)}</saml:Audience></saml:AudienceRestriction>` +
      `</saml:Conditions>` +
      `<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="${id()}">` +
      `<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>` +
      `</saml:AuthnStatement>` +
      (attributes
        ? `<saml:AttributeStatement>${attributes}</saml:AttributeStatement>`
        : '') +
      `</saml:Assertion>` +
      `</samlp:Response>`;

    let out = xml;
    if (o.sign !== false) {
      const signer = new SignedXml({
        privateKey: (o.signWith ?? this.privateKey).export({
          type: 'pkcs8',
          format: 'pem',
        }),
        signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
        canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
      });
      signer.addReference({
        xpath: "//*[local-name(.)='Assertion']",
        transforms: [
          'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
          'http://www.w3.org/2001/10/xml-exc-c14n#',
        ],
        digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
      });
      signer.computeSignature(xml, {
        location: {
          reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']",
          action: 'after',
        },
      });
      out = signer.getSignedXml();
    }
    if (o.tamper) out = o.tamper(out);
    return Buffer.from(out, 'utf8').toString('base64');
  }

  // For trying sign-in in a browser: a page of users, and a form that
  // posts the response back, as a real provider does.
  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        res.writeHead(500).end('error');
      });
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(this.port, '127.0.0.1', resolve),
    );
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    if (url.pathname !== '/sso') {
      res.writeHead(404).end('not found');
      return;
    }
    const samlRequest = url.searchParams.get('SAMLRequest') ?? '';
    const relayState = url.searchParams.get('RelayState') ?? '';
    const request = inflateRawSync(Buffer.from(samlRequest, 'base64')).toString('utf8');
    const requestId = /\bID="([^"]+)"/.exec(request)?.[1] ?? null;
    const acsUrl = /\bAssertionConsumerServiceURL="([^"]+)"/.exec(request)?.[1] ?? '';
    const audience = /<saml:Issuer[^>]*>([^<]+)</.exec(request)?.[1] ?? '';

    const as = url.searchParams.get('login_as');
    const user = this.options.users.find((u) => u.nameId === as);
    if (!user) {
      const links = this.options.users
        .map((u) => {
          const next = new URL(url);
          next.searchParams.set('login_as', u.nameId);
          return `<li><a href="${esc(next.pathname + next.search)}">${esc(u.nameId)}</a></li>`;
        })
        .join('');
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          `<!doctype html><title>Mock SAML identity provider</title><h1>Mock SAML identity provider</h1><p>Sign in as:</p><ul>${links}</ul>`,
        );
      return;
    }
    const response = this.response({ user, requestId, acsUrl, audience });
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(
        `<!doctype html><title>Signing in</title><form method="post" action="${esc(acsUrl)}">` +
          `<input type="hidden" name="SAMLResponse" value="${esc(response)}">` +
          `<input type="hidden" name="RelayState" value="${esc(relayState)}">` +
          `<button type="submit">Continue to the dashboard</button></form>`,
      );
  }
}
