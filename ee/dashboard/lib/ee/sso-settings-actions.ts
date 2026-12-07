"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api";
import { can, type Role } from "@/lib/roles";
import { readSession } from "@/lib/session";
import { ssoSettingsApi, type SsoProtocol, type SsoSettings } from "./sso-settings";

// Enterprise: commercial licence, see ee/LICENSE.
//
// The two changes the single sign-on settings page makes. Everything this
// file exports is an endpoint anyone can POST to, so each action checks the
// session and the role itself, and takes the actor from the session. The
// backend is the real validator: the checks here only catch what is plainly
// wrong, and what must never be sent at all.

export interface SsoSettingsState {
  error?: string;
  // What the last save came to.
  saved?: { loginName: string; protocol: SsoProtocol };
}

export interface RequireSsoState {
  error?: string;
  saved?: { requireSso: boolean };
}

// The signed-in admin's name, or null for a person who is not an admin.
async function adminActor(): Promise<string | null> {
  const session = await readSession();
  if (!session) redirect("/login");
  return can(session.role, "admin") ? session.actor : null;
}

const NOT_ADMIN = "Sign-in settings are for admins.";

function message(err: unknown): string {
  if (err instanceof ApiError && err.status === 402) {
    return "This Riskbound server runs the Community edition, which has no single sign-on.";
  }
  return err instanceof ApiError ? err.message : "Riskbound could not be reached. Try again.";
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Group values, one on each line. A value may hold a comma, as a directory
// name such as CN=Admins,OU=Groups does.
const groups = (value: string) => [
  ...new Set(
    value
      .split(/[\r\n]+/)
      .map((v) => v.trim())
      .filter(Boolean),
  ),
];

// Email domains, separated by commas or spaces. "@example.com" is taken as
// "example.com".
const domains = (value: string) => [
  ...new Set(
    value
      .split(/[\s,]+/)
      .map((v) => v.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean),
  ),
];

const SECRET_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const ROLES: readonly Role[] = ["viewer", "approver", "admin"];

// Saves how people sign in and what role each group gives. It never changes
// whether SSO is required: that has its own action, below, so a save cannot
// turn it on or off by accident.
export async function saveSsoSettings(
  _prev: SsoSettingsState,
  form: FormData,
): Promise<SsoSettingsState> {
  const actor = await adminActor();
  if (!actor) return { error: NOT_ADMIN };

  const protocol = text(form, "protocol");
  if (protocol !== "oidc" && protocol !== "saml") {
    return { error: "Choose OpenID Connect or SAML." };
  }
  const saml = protocol === "saml";
  const loginName = text(form, "login_name");
  if (!loginName) return { error: "Enter a sign-in name." };
  const issuer = text(form, "issuer");
  if (!issuer) {
    return { error: saml ? "Enter the identity provider's entity ID." : "Enter the issuer URL." };
  }
  const clientId = text(form, "client_id");
  if (!clientId) {
    return { error: saml ? "Enter this service's entity ID." : "Enter the client id." };
  }

  const secretName = saml ? "" : text(form, "client_secret_name");
  if (secretName && !SECRET_NAME.test(secretName)) {
    return {
      error:
        "The client secret name is a name, not the secret. Use letters, digits, dots, - and _.",
    };
  }
  const entryPoint = saml ? text(form, "saml_entry_point") : "";
  const cert = saml ? text(form, "saml_idp_cert") : "";
  if (saml && !entryPoint) return { error: "Enter the identity provider's sign-in URL." };
  if (saml && !cert) return { error: "Paste the identity provider's signing certificate." };
  // A private key is never sent on. It should not have been pasted here.
  if (/PRIVATE KEY/i.test(cert)) {
    return {
      error:
        "That is a private key. Paste the identity provider's public signing certificate instead.",
    };
  }

  const defaultRoleText = text(form, "default_role");
  if (defaultRoleText && !ROLES.includes(defaultRoleText as Role)) {
    return { error: "Unknown default role." };
  }
  const defaultRole = defaultRoleText ? (defaultRoleText as Role) : null;
  const roleMap = {
    admin: groups(text(form, "role_admin")),
    approver: groups(text(form, "role_approver")),
    viewer: groups(text(form, "role_viewer")),
  };
  // Nobody would get the admin role. The page asks first; a direct POST
  // without the answer is refused here.
  if (
    defaultRole !== "admin" &&
    roleMap.admin.length === 0 &&
    form.get("confirm_no_admin") !== "yes"
  ) {
    return {
      error:
        "With these settings nobody can sign in as an admin with SSO. Give a group the admin role, or confirm the warning to save anyway.",
    };
  }

  let saved: SsoSettings;
  try {
    // Whether SSO is required stays as it is on the server now.
    const current = await ssoSettingsApi.get();
    saved = await ssoSettingsApi.put({
      login_name: loginName,
      issuer,
      client_id: clientId,
      client_secret_name: secretName || null,
      allowed_domains: domains(text(form, "allowed_domains")),
      require_sso: current.configured ? current.requireSso : false,
      role_claim: text(form, "role_claim") || "groups",
      role_map: roleMap,
      default_role: defaultRole,
      protocol,
      saml_entry_point: saml ? entryPoint : null,
      saml_idp_cert: saml ? cert : null,
      actor,
    });
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return saved.configured
    ? { saved: { loginName: saved.loginName, protocol: saved.protocol } }
    : { error: "Riskbound did not keep the settings. Try again." };
}

// Turns "require SSO" on or off, and changes nothing else: it sends back
// what is saved on the server with the one flag changed. Turning it on stops
// people signing in with an admin key, so it needs the confirmation.
export async function setRequireSso(
  _prev: RequireSsoState,
  form: FormData,
): Promise<RequireSsoState> {
  const actor = await adminActor();
  if (!actor) return { error: NOT_ADMIN };
  const on = form.get("on") === "true";
  if (on && form.get("confirm") !== "yes") {
    return { error: "Confirm before requiring SSO." };
  }

  let saved: SsoSettings;
  try {
    const current = await ssoSettingsApi.get();
    if (!current.configured) {
      return { error: "Set up single sign-on first. Then you can require it." };
    }
    // The role fields are left out, so the backend keeps them as they are.
    saved = await ssoSettingsApi.put({
      login_name: current.loginName,
      issuer: current.issuer,
      client_id: current.clientId,
      client_secret_name: current.clientSecretName,
      allowed_domains: current.allowedDomains,
      require_sso: on,
      protocol: current.protocol,
      saml_entry_point: current.samlEntryPoint,
      saml_idp_cert: current.samlIdpCert,
      actor,
    });
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return saved.configured
    ? { saved: { requireSso: saved.requireSso } }
    : { error: "Riskbound did not keep the setting. Try again." };
}
