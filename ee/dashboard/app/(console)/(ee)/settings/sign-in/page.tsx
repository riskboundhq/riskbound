import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { ApiError, requireSession } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { can, roleLabel, roleWithArticle } from "@/lib/roles";
import { ssoCallbackUrl, ssoSamlUrl } from "@/lib/ee/sso";
import { ssoSettingsApi, type SsoConfigured, type SsoSettings } from "@/lib/ee/sso-settings";
import { RequireSso, SignInSettingsForm } from "./sign-in-form";

// Single sign-on settings. Enterprise: commercial licence, see ee/LICENSE.

export const metadata: Metadata = { title: "Single sign-on" };

export default function SignInSettingsPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Single sign-on"
        description="How your people sign in to this dashboard through your identity provider, and what each of them may do."
      />
      <Suspense fallback={<Loading rows={8} />}>
        <Settings />
      </Suspense>
    </div>
  );
}

// Checks the session and the role before asking for anything. The settings
// are for admins: the backend refuses everyone else, so they are not asked
// for. The actions check again.
async function Settings() {
  const session = await requireSession();
  if (!can(session.role, "admin")) {
    return (
      <Notice>
        Sign-in settings are for admins. You are signed in as {roleWithArticle(session.role)}. Ask
        an admin if how people sign in needs to change.
      </Notice>
    );
  }

  let settings: SsoSettings;
  try {
    settings = await ssoSettingsApi.get();
  } catch (err) {
    // A Community backend answers 402: this dashboard has the page, the
    // server does not have single sign-on.
    if (err instanceof ApiError && err.status === 402) {
      return (
        <Notice>
          Single sign-on is part of Riskbound Enterprise. This Riskbound server runs the Community
          edition, so people sign in with an admin key.
        </Notice>
      );
    }
    // The role changed since sign-in. The backend says which role is needed.
    if (err instanceof ApiError && err.status === 403) return <Notice>{err.message}</Notice>;
    throw err;
  }

  // Only what the form needs crosses to the browser: the settings, which
  // hold no secret, the two addresses and how the person signed in. Never
  // the session's credential.
  return (
    <>
      <Current settings={settings} />
      <section>
        <SectionTitle>{settings.configured ? "Change it" : "Set it up"}</SectionTitle>
        <SignInSettingsForm
          settings={settings}
          addresses={{ callback: ssoCallbackUrl(), saml: ssoSamlUrl() }}
          ssoSession={session.kind === "sso"}
        />
      </section>
      <section>
        <SectionTitle>Require SSO</SectionTitle>
        <RequireSso settings={settings} keySession={session.kind === "key"} />
      </section>
    </>
  );
}

// The current state in plain words.
function Current({ settings }: { settings: SsoSettings }) {
  if (!settings.configured) {
    return (
      <section data-testid="sso-state" className="rounded-xl border border-border bg-card p-5">
        <p className="text-sm">Single sign-on is not set up.</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          People sign in to this dashboard with an admin key. Fill in the form below to let them
          sign in through your identity provider.
        </p>
      </section>
    );
  }
  return (
    <section data-testid="sso-state" className="rounded-xl border border-border bg-card p-5">
      <p className="text-sm">
        {settings.protocol === "saml" ? "SAML" : "OpenID Connect"} with{" "}
        <span className="font-mono text-xs break-all">{settings.issuer}</span>.
      </p>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">Sign-in name</dt>
          <dd className="mt-1 font-mono text-xs">{settings.loginName}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Sign-in with SSO</dt>
          <dd className="mt-1">
            {settings.requireSso ? "Required" : "Not required. An admin key also works"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">A person no group matches</dt>
          <dd className="mt-1">{unmatched(settings)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Last changed</dt>
          <dd className="mt-1">{dateTime(settings.updatedAt)}</dd>
        </div>
      </dl>
    </section>
  );
}

const unmatched = (settings: SsoConfigured) =>
  settings.defaultRole === null
    ? "May not sign in"
    : `Signs in as ${roleLabel(settings.defaultRole).toLowerCase()}`;
