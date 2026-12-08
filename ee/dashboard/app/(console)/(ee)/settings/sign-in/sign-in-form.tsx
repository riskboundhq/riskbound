"use client";

// Enterprise: commercial licence, see ee/LICENSE.

import { useActionState, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  saveSsoSettings,
  setRequireSso,
  type RequireSsoState,
  type SsoSettingsState,
} from "@/lib/ee/sso-settings-actions";
import type { SsoProtocol, SsoSettings } from "@/lib/ee/sso-settings";

const SELECT = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";
const CARD = "grid gap-5 rounded-xl border border-border bg-card p-5";

const PROTOCOL_NAME: Record<SsoProtocol, string> = { oidc: "OpenID Connect", saml: "SAML" };

// The first option is the safe one: a person no group matches stays out.
const DEFAULT_ROLES = [
  { value: "", label: "May not sign in" },
  { value: "viewer", label: "Viewer" },
  { value: "approver", label: "Approver" },
  { value: "admin", label: "Admin" },
];

interface Addresses {
  // Null when DASHBOARD_URL is not set on this dashboard.
  callback: string | null;
  saml: string | null;
}

// The form that sets up single sign-on or changes it. It does not hold the
// "require SSO" switch: that is RequireSso, below, with its own confirmation.
export function SignInSettingsForm({
  settings,
  addresses,
  ssoSession,
}: {
  settings: SsoSettings;
  addresses: Addresses;
  // The person is signed in with SSO, so a wrong mapping can lock them out.
  ssoSession: boolean;
}) {
  const [state, action, pending] = useActionState<SsoSettingsState, FormData>(saveSsoSettings, {});
  return (
    <div className="grid gap-4">
      {/* The key puts the saved values back in the fields after a save. */}
      <Fields
        key={settings.configured ? settings.updatedAt : "new"}
        settings={settings}
        addresses={addresses}
        ssoSession={ssoSession}
        action={action}
        pending={pending}
      />
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      {!state.error && state.saved && (
        <p role="status" data-testid="sso-saved" className="text-sm text-muted-foreground">
          Saved. People sign in with {PROTOCOL_NAME[state.saved.protocol]}, using the name{" "}
          <span className="font-mono text-foreground">{state.saved.loginName}</span>. The summary
          above shows what is saved now.
        </p>
      )}
    </div>
  );
}

function Fields({
  settings,
  addresses,
  ssoSession,
  action,
  pending,
}: {
  settings: SsoSettings;
  addresses: Addresses;
  ssoSession: boolean;
  action: (form: FormData) => void;
  pending: boolean;
}) {
  const saved = settings.configured ? settings : null;
  const formRef = useRef<HTMLFormElement>(null);

  // Every field is held here, so nothing typed is lost when a save is
  // refused or the protocol is switched and switched back.
  const [loginName, setLoginName] = useState(saved?.loginName ?? "");
  const [protocol, setProtocol] = useState<SsoProtocol>(saved?.protocol ?? "oidc");
  const savedOidc = saved?.protocol === "oidc" ? saved : null;
  const savedSaml = saved?.protocol === "saml" ? saved : null;
  const [oidcIssuer, setOidcIssuer] = useState(savedOidc?.issuer ?? "");
  const [oidcClientId, setOidcClientId] = useState(savedOidc?.clientId ?? "");
  const [secretName, setSecretName] = useState(savedOidc?.clientSecretName ?? "");
  const [samlIssuer, setSamlIssuer] = useState(savedSaml?.issuer ?? "");
  const [samlEntityId, setSamlEntityId] = useState(savedSaml?.clientId ?? "");
  const [samlEntryPoint, setSamlEntryPoint] = useState(savedSaml?.samlEntryPoint ?? "");
  const [samlCert, setSamlCert] = useState(savedSaml?.samlIdpCert ?? "");
  const [roleClaim, setRoleClaim] = useState(saved?.roleClaim ?? "groups");
  const [roleAdmin, setRoleAdmin] = useState((saved?.roleMap.admin ?? []).join("\n"));
  const [roleApprover, setRoleApprover] = useState((saved?.roleMap.approver ?? []).join("\n"));
  const [roleViewer, setRoleViewer] = useState((saved?.roleMap.viewer ?? []).join("\n"));
  const [defaultRole, setDefaultRole] = useState<string>(saved?.defaultRole ?? "");
  const [allowedDomains, setAllowedDomains] = useState((saved?.allowedDomains ?? []).join(", "));

  const saml = protocol === "saml";
  const privateKey = saml && /PRIVATE KEY/i.test(samlCert);
  // Nobody would get the admin role: no group gives it and it is not the
  // default. The save asks first.
  const noAdmin = defaultRole !== "admin" && roleAdmin.trim() === "";
  const secretUnchanged = savedOidc !== null && secretName.trim() === savedOidc.clientSecretName;

  // Sends the whole form with the answer to the warning.
  const saveAnyway = () => {
    const form = formRef.current;
    if (!form || !form.reportValidity()) return;
    const data = new FormData(form);
    data.set("confirm_no_admin", "yes");
    return action(data);
  };

  return (
    <form ref={formRef} action={action} className="grid gap-6">
      <section className={CARD}>
        <Field
          id="sso-login-name"
          label="Sign-in name"
          note="What your people type on the sign-in page to reach your identity provider. Letters, digits and -. For example acme."
        >
          <Input
            id="sso-login-name"
            name="login_name"
            value={loginName}
            onChange={(e) => setLoginName(e.target.value)}
            required
            minLength={2}
            maxLength={60}
            spellCheck={false}
            autoComplete="off"
            className="max-w-xs"
          />
        </Field>
        <Field
          id="sso-protocol"
          label="Protocol"
          note="Use the one your identity provider speaks. Okta, Entra ID, Google and Keycloak speak both."
        >
          <select
            id="sso-protocol"
            name="protocol"
            value={protocol}
            onChange={(e) => setProtocol(e.target.value === "saml" ? "saml" : "oidc")}
            className={`${SELECT} max-w-xs`}
          >
            <option value="oidc">OpenID Connect</option>
            <option value="saml">SAML 2.0</option>
          </select>
        </Field>
      </section>

      {saml ? (
        <section className={CARD}>
          <h3 className="text-sm font-medium">SAML</h3>
          <Field
            id="sso-saml-issuer"
            label="Identity provider entity ID"
            note="The name your identity provider gives itself. Often a URL."
          >
            <Input
              id="sso-saml-issuer"
              name="issuer"
              value={samlIssuer}
              onChange={(e) => setSamlIssuer(e.target.value)}
              required
              maxLength={500}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field
            id="sso-saml-entry"
            label="Sign-in URL"
            note="Where your identity provider signs people in. People are sent there from the sign-in page."
          >
            <Input
              id="sso-saml-entry"
              name="saml_entry_point"
              type="url"
              value={samlEntryPoint}
              onChange={(e) => setSamlEntryPoint(e.target.value)}
              required
              maxLength={1000}
              spellCheck={false}
              autoComplete="off"
              placeholder="https://idp.example.com/sso/saml"
            />
          </Field>
          <Field
            id="sso-saml-cert"
            label="Signing certificate"
            note="Your identity provider's public signing certificate, as PEM. It is public data. A private key will be refused: never paste one here."
          >
            <Textarea
              id="sso-saml-cert"
              name="saml_idp_cert"
              value={samlCert}
              onChange={(e) => setSamlCert(e.target.value)}
              required
              maxLength={20000}
              rows={6}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={privateKey || undefined}
              placeholder={"-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"}
              className="max-h-64 font-mono text-xs md:text-xs"
            />
            {privateKey && (
              <p role="alert" className="text-xs text-destructive">
                That looks like a private key. Remove it and paste the public certificate. If the
                key is real, treat it as leaked and replace it at your identity provider.
              </p>
            )}
          </Field>
          <Field
            id="sso-saml-entity"
            label="This service's entity ID"
            note="The name Riskbound has at your identity provider, also called the audience. Type the same value in both places."
          >
            <Input
              id="sso-saml-entity"
              name="client_id"
              value={samlEntityId}
              onChange={(e) => setSamlEntityId(e.target.value)}
              required
              maxLength={500}
              spellCheck={false}
              autoComplete="off"
              placeholder="riskbound-dashboard"
            />
          </Field>
        </section>
      ) : (
        <section className={CARD}>
          <h3 className="text-sm font-medium">OpenID Connect</h3>
          <Field
            id="sso-oidc-issuer"
            label="Issuer URL"
            note="Your identity provider's issuer. Riskbound reads its settings from there."
          >
            <Input
              id="sso-oidc-issuer"
              name="issuer"
              value={oidcIssuer}
              onChange={(e) => setOidcIssuer(e.target.value)}
              required
              maxLength={500}
              spellCheck={false}
              autoComplete="off"
              placeholder="https://login.example.com"
            />
          </Field>
          <Field
            id="sso-oidc-client"
            label="Client id"
            note="The id your identity provider gave the Riskbound application."
          >
            <Input
              id="sso-oidc-client"
              name="client_id"
              value={oidcClientId}
              onChange={(e) => setOidcClientId(e.target.value)}
              required
              maxLength={500}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field
            id="sso-oidc-secret"
            label="Client secret name"
            note="The name of a secret in the server's own settings (SSO_CLIENT_SECRETS). Never the secret itself: do not paste a secret here. Leave it empty for a public client."
          >
            <Input
              id="sso-oidc-secret"
              name="client_secret_name"
              value={secretName}
              onChange={(e) => setSecretName(e.target.value)}
              maxLength={100}
              pattern="[A-Za-z0-9_.\-]{1,100}"
              title="A name: letters, digits, dots, - and _"
              spellCheck={false}
              autoComplete="off"
              className="max-w-xs"
            />
            {secretUnchanged && savedOidc.clientSecretFound !== null && (
              <p
                data-testid="sso-secret-found"
                className={
                  savedOidc.clientSecretFound
                    ? "text-xs text-emerald-300"
                    : "text-xs text-destructive"
                }
              >
                {savedOidc.clientSecretFound
                  ? "Found on the server."
                  : "Not found on the server. Sign-in will fail until the server has a secret with this name."}
              </p>
            )}
          </Field>
        </section>
      )}

      <section className={CARD}>
        <div>
          <h3 className="text-sm font-medium">Give these to your identity provider</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            Your identity provider sends people back to these addresses. The Riskbound server must
            list them too, in SSO_REDIRECT_URIS, or it refuses the sign-in.
          </p>
        </div>
        {addresses.callback === null || addresses.saml === null ? (
          <p role="status" className="text-sm text-[#ef8597]">
            DASHBOARD_URL is not set on this dashboard, so it does not know its own address and
            sign-in with SSO cannot start. Set it to the address people open, then come back for the
            values.
          </p>
        ) : (
          <div className="grid gap-4">
            <Address
              label={
                saml
                  ? "OpenID Connect redirect URL (not used with SAML)"
                  : "OpenID Connect redirect URL"
              }
              value={addresses.callback}
              testId="sso-callback-url"
            />
            <Address
              label={
                saml
                  ? "SAML address (assertion consumer service URL)"
                  : "SAML address (not used with OpenID Connect)"
              }
              value={addresses.saml}
              testId="sso-saml-url"
            />
          </div>
        )}
      </section>

      <section className={CARD}>
        <div>
          <h3 className="text-sm font-medium">Roles</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            A person&apos;s role comes from their groups at your identity provider. A viewer reads.
            An approver also answers approvals. An admin changes everything. A person in several
            groups gets the highest role any of them gives.
          </p>
        </div>
        <Field
          id="sso-role-claim"
          label="Groups claim"
          note={
            saml
              ? "The attribute of the SAML answer that lists a person's groups."
              : "The claim of the ID token that lists a person's groups."
          }
        >
          <Input
            id="sso-role-claim"
            name="role_claim"
            value={roleClaim}
            onChange={(e) => setRoleClaim(e.target.value)}
            maxLength={200}
            spellCheck={false}
            autoComplete="off"
            placeholder="groups"
            className="max-w-xs"
          />
        </Field>
        {/* One group on each line, so a long name must not wrap into two. */}
        <div className="grid gap-5">
          <Field id="sso-role-admin" label="Groups that give admin">
            <Textarea
              id="sso-role-admin"
              name="role_admin"
              value={roleAdmin}
              onChange={(e) => setRoleAdmin(e.target.value)}
              rows={2}
              spellCheck={false}
              placeholder="riskbound-admins"
              wrap="off"
              className="overflow-x-auto font-mono text-xs"
            />
          </Field>
          <Field id="sso-role-approver" label="Groups that give approver">
            <Textarea
              id="sso-role-approver"
              name="role_approver"
              value={roleApprover}
              onChange={(e) => setRoleApprover(e.target.value)}
              rows={2}
              spellCheck={false}
              placeholder="riskbound-approvers"
              wrap="off"
              className="overflow-x-auto font-mono text-xs"
            />
          </Field>
          <Field id="sso-role-viewer" label="Groups that give viewer">
            <Textarea
              id="sso-role-viewer"
              name="role_viewer"
              value={roleViewer}
              onChange={(e) => setRoleViewer(e.target.value)}
              rows={2}
              spellCheck={false}
              placeholder="riskbound-viewers"
              wrap="off"
              className="overflow-x-auto font-mono text-xs"
            />
          </Field>
        </div>
        <p className="-mt-2 text-xs text-muted-foreground">
          Group values exactly as your identity provider sends them, one on each line.
        </p>
        <Field
          id="sso-default-role"
          label="Role for a person no group matches"
          note="May not sign in is the safe choice: a person gets in because a group gave them a role."
        >
          <select
            id="sso-default-role"
            name="default_role"
            value={defaultRole}
            onChange={(e) => setDefaultRole(e.target.value)}
            className={`${SELECT} max-w-xs`}
          >
            {DEFAULT_ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </Field>
        {noAdmin && (
          <p role="status" data-testid="sso-no-admin" className="text-sm text-[#ef8597]">
            No group gives the admin role and it is not the default, so nobody can sign in as an
            admin with SSO.
          </p>
        )}
      </section>

      <section className={CARD}>
        <Field
          id="sso-domains"
          label="Allowed email domains (optional)"
          note="Only people whose email is in one of these domains may sign in. Separate them with commas. Leave it empty to allow every account your identity provider lets through."
        >
          <Input
            id="sso-domains"
            name="allowed_domains"
            value={allowedDomains}
            onChange={(e) => setAllowedDomains(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            placeholder="example.com"
          />
        </Field>
      </section>

      <div className="grid gap-3">
        {ssoSession && (
          <p
            role="note"
            data-testid="sso-session-caution"
            className="rounded-md border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
          >
            You are signed in with SSO. Changing the mapping does not change your current session. A
            wrong mapping can lock people out at their next sign-in, and that includes you.
          </p>
        )}
        <div>
          {noAdmin ? (
            <ConfirmDialog
              trigger={
                <Button type="button" disabled={pending || privateKey}>
                  {pending ? "Saving…" : "Save"}
                </Button>
              }
              title="Save with no admin?"
              description={
                saved?.requireSso
                  ? "With these settings nobody can sign in as an admin with SSO. SSO is required, so nobody could change anything in this dashboard. Only an admin key, through the API, could put it right."
                  : "With these settings nobody can sign in as an admin with SSO. People who sign in could not change these settings again. An admin key still can."
              }
              confirm="Save anyway"
              destructive
              action={saveAnyway}
              pending={pending}
            >
              {null}
            </ConfirmDialog>
          ) : (
            <Button type="submit" disabled={pending || privateKey}>
              {pending ? "Saving…" : "Save"}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}

function Field({
  id,
  label,
  note,
  children,
}: {
  id: string;
  label: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {note && <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>}
    </div>
  );
}

// A value to copy, never to edit.
function Address({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code
          data-testid={testId}
          className="min-w-0 flex-1 rounded bg-muted px-2 py-1.5 font-mono text-xs break-all select-all"
        >
          {value}
        </code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}

// Whether people must use SSO. Kept apart from the form above: it is the one
// change here that can shut people out at once. Turning it on asks first.
// Turning it off does not.
export function RequireSso({
  settings,
  keySession,
}: {
  settings: SsoSettings;
  // The person is signed in with an admin key, which stops working here the
  // moment SSO is required.
  keySession: boolean;
}) {
  const [state, action, pending] = useActionState<RequireSsoState, FormData>(setRequireSso, {});
  const configured = settings.configured;
  const on = configured && settings.requireSso;
  const noAdmin =
    configured && settings.defaultRole !== "admin" && (settings.roleMap.admin ?? []).length === 0;

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="max-w-xl">
          <p className="text-sm" data-testid="sso-require-state">
            {on
              ? "SSO is required. People cannot sign in to this dashboard with an admin key."
              : "SSO is not required. People can sign in with SSO or with an admin key."}
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            {on
              ? "Only a person signed in with SSO can answer approvals. Admin keys keep working for machines."
              : "When SSO is required, people can no longer sign in to this dashboard with an admin key, and only a person signed in with SSO can answer approvals. Admin keys keep working for machines."}
          </p>
          {!configured && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Save the settings above first. Then try a sign-in with SSO before you require it.
            </p>
          )}
        </div>

        {configured &&
          (on ? (
            <form action={action}>
              <input type="hidden" name="on" value="false" />
              <Button type="submit" variant="outline" disabled={pending}>
                Stop requiring SSO
              </Button>
            </form>
          ) : (
            <ConfirmDialog
              trigger={
                <Button variant="outline" className="text-[#ef8597] hover:text-[#ef8597]">
                  Require SSO
                </Button>
              }
              title="Require SSO?"
              description={
                <>
                  People can no longer sign in to this dashboard with an admin key. Make sure at
                  least one person can sign in with SSO as an admin first. Admin keys keep working
                  for machines, and can turn this off again through the API.
                  {noAdmin &&
                    " Right now no group gives the admin role and it is not the default, so nobody could sign in as an admin."}
                  {keySession &&
                    " You are signed in with an admin key, so you will be signed out and must sign in with SSO."}
                </>
              }
              confirm="Require SSO"
              destructive
              action={action}
              pending={pending}
            >
              <input type="hidden" name="on" value="true" />
              <input type="hidden" name="confirm" value="yes" />
            </ConfirmDialog>
          ))}
      </div>

      {state.error && (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {state.error}
        </p>
      )}
      {!state.error && state.saved && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          {state.saved.requireSso
            ? "Saved. SSO is now required."
            : "Saved. SSO is no longer required. People can sign in with an admin key again."}
        </p>
      )}
    </div>
  );
}
