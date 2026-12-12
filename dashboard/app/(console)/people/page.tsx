import type { Metadata } from "next";
import { Suspense } from "react";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { AddPersonForm, MyPasskeys, PeopleRuleBox, PeopleTable } from "@/components/people";
import { MyPassword } from "@/components/password";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "People" };

// The people of the organisation who sign in as themselves, with a passkey
// (ADR 0040). Everyone sees their own passkeys. The list, and adding and
// removing people, are for admins: the backend checks every call.
export default function PeoplePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="People"
        description="Each person signs in as themselves, with a password or a passkey, and what they approve or change is recorded under their name."
      />
      <Suspense fallback={<Loading />}>
        <People />
      </Suspense>
    </div>
  );
}

async function People() {
  const session = await requireSession();
  const admin = can(session.role, "admin");
  const [rule, me] = await Promise.all([
    admin ? api.peopleRule() : Promise.resolve(null),
    session.kind === "passkey" ? api.me() : Promise.resolve(null),
  ]);

  if (admin && rule && !rule.available) {
    return (
      <Notice>
        Sign-in with a passkey is not set up on this server. Set DASHBOARD_URL on the API to the
        address people open this dashboard at, and start it again. A passkey belongs to that address
        and works nowhere else.
      </Notice>
    );
  }
  if (admin && !rule) {
    return <Notice>This Riskbound server is older than the People page. Update it first.</Notice>;
  }

  return (
    <>
      {me && (
        <section>
          <SectionTitle>Your passkeys</SectionTitle>
          <MyPasskeys me={me} />
        </section>
      )}
      {me && me.hasPassword !== undefined && (
        <section>
          <SectionTitle>Your password</SectionTitle>
          <MyPassword has={me.hasPassword} />
        </section>
      )}
      {admin ? (
        <>
          <section>
            <SectionTitle>Add a person</SectionTitle>
            <AddPersonForm />
          </section>
          <section>
            <SectionTitle>Everyone</SectionTitle>
            <Suspense fallback={<Loading />}>
              <List />
            </Suspense>
          </section>
          {rule && (
            <section>
              <SectionTitle>Admin keys in the dashboard</SectionTitle>
              <PeopleRuleBox rule={rule} person={session.kind !== "key"} />
            </section>
          )}
        </>
      ) : (
        !me && <Notice>Adding and removing people is for admins.</Notice>
      )}
    </>
  );
}

async function List() {
  const people = await api.people();
  if (!people || people.length === 0) {
    return (
      <Empty>
        Nobody yet. Add yourself first: you get a link, add a passkey, and sign in as yourself from
        then on.
      </Empty>
    );
  }
  return <PeopleTable people={people} />;
}
