import "server-only";
import { callApi } from "@/lib/api";
import type { Role } from "@/lib/roles";

// The single sign-on settings of this organisation, for the settings page.
// Enterprise: commercial licence, see ee/LICENSE. Copied into
// dashboard/lib/ee/ at build time by dashboard/scripts/ee-overlay.mjs.
//
// The shapes are copied from ee/src/sso/ in the backend (sso.service.ts
// `settings()` and the zod `settingsSchema` in sso.controller.ts). A change
// there needs the matching change here.

export type SsoProtocol = "oidc" | "saml";

// Which group values give which role.
export type SsoRoleMap = Partial<Record<Role, string[]>>;

export interface SsoConfigured {
  configured: true;
  loginName: string;
  // OpenID Connect: the issuer URL. SAML: the identity provider's entity ID.
  issuer: string;
  // OpenID Connect: the client id. SAML: this service's own entity ID.
  clientId: string;
  // The name of a secret in the server's settings, never the secret.
  clientSecretName: string | null;
  // Whether the server has a secret of that name. Null when none is named.
  clientSecretFound: boolean | null;
  allowedDomains: string[];
  requireSso: boolean;
  roleClaim: string;
  roleMap: SsoRoleMap;
  // Null: a person no group matches may not sign in.
  defaultRole: Role | null;
  protocol: SsoProtocol;
  samlEntryPoint: string | null;
  // The provider's public signing certificate. Never a private key.
  samlIdpCert: string | null;
  updatedAt: string;
}

export type SsoSettings = { configured: false } | SsoConfigured;

// The body of PUT /v1/sso/settings. The role fields may be left out: the
// backend then keeps what is saved.
export interface SsoSettingsBody {
  login_name: string;
  issuer: string;
  client_id: string;
  client_secret_name: string | null;
  allowed_domains: string[];
  require_sso: boolean;
  role_claim?: string;
  role_map?: SsoRoleMap;
  default_role?: Role | null;
  protocol: SsoProtocol;
  saml_entry_point: string | null;
  saml_idp_cert: string | null;
  actor: string;
}

// Admin only. A Community backend answers 402.
export const ssoSettingsApi = {
  get: () => callApi<SsoSettings>("/v1/sso"),
  put: (body: SsoSettingsBody) => callApi<SsoSettings>("/v1/sso/settings", { method: "PUT", body }),
};
