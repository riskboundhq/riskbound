import type { Metadata } from "next";
import { Suspense } from "react";
import { BoundKeysRule } from "@/components/bound-keys-rule";
import { CreateKeyForm } from "@/components/create-key-form";
import { StatusBadge } from "@/components/badges";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { RevokeKey } from "@/components/revoke-key";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, requireSession } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { can, roleWithArticle } from "@/lib/roles";

export const metadata: Metadata = { title: "Keys" };

export default function KeysPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Keys"
        description="Keys for agent code, gateways and scripts. A key is shown once when it is made; only its hash is kept."
      />
      <Suspense fallback={<Loading />}>
        <Keys />
      </Suspense>
    </div>
  );
}

// Checks the session and the role before showing anything. Keys are for
// admins: the backend refuses everyone else, even for reading the list, so
// the list is not asked for. The actions check again.
async function Keys() {
  const { role } = await requireSession();
  if (!can(role, "admin")) {
    return (
      <Notice>
        Keys are for admins. You are signed in as {roleWithArticle(role)}. Ask an admin if you need
        a key made or revoked.
      </Notice>
    );
  }
  return (
    <>
      <section>
        <SectionTitle>Make a key</SectionTitle>
        <Suspense fallback={<Loading rows={1} />}>
          <Make />
        </Suspense>
      </section>
      <section>
        <SectionTitle>All keys</SectionTitle>
        <Suspense fallback={<Loading />}>
          <List />
        </Suspense>
      </section>
      <Suspense fallback={null}>
        <Rule />
      </Suspense>
    </>
  );
}

// The form needs the registered agents, to make a key for one of them, and
// whether a key for any agent is still allowed.
async function Make() {
  const [agents, rule] = await Promise.all([api.agents().catch(() => []), api.bindingRule()]);
  return (
    <CreateKeyForm
      agents={agents.filter((a) => a.status !== "killed").map((a) => a.key)}
      boundOnly={rule?.boundOnly ?? false}
    />
  );
}

// Nothing on a backend from before bound keys.
async function Rule() {
  const rule = await api.bindingRule();
  if (!rule) return null;
  return (
    <section>
      <SectionTitle>Bound keys</SectionTitle>
      <BoundKeysRule rule={rule} />
    </section>
  );
}

async function List() {
  const keys = await api.keys();
  if (keys.length === 0) return <Empty>No keys yet.</Empty>;
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Key</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>Prefix</TableHead>
            <TableHead>Created</TableHead>
            <TableHead>Last used</TableHead>
            <TableHead className="text-right">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.map((k) => (
            <TableRow key={k.id} data-testid={`key-${k.prefix}`}>
              <TableCell>
                <div className="text-sm">{k.name}</div>
                {k.agents.length > 0 && (
                  <div className="font-mono text-xs text-muted-foreground">
                    for {k.agents.join(", ")}
                  </div>
                )}
                {k.role === "agent" && k.agents.length === 0 && !k.revokedAt && (
                  <div className="text-xs text-[#e2c27d]">any agent: not bound</div>
                )}
              </TableCell>
              <TableCell>
                <StatusBadge status={k.role} />
              </TableCell>
              <TableCell className="font-mono text-xs">{k.prefix}…</TableCell>
              <TableCell className="font-mono text-xs">{dateTime(k.createdAt)}</TableCell>
              <TableCell className="font-mono text-xs">
                {k.lastUsedAt ? dateTime(k.lastUsedAt) : "never"}
              </TableCell>
              <TableCell className="text-right">
                {k.revokedAt ? (
                  <span className="text-xs text-muted-foreground">
                    Revoked {dateTime(k.revokedAt)}
                  </span>
                ) : (
                  <RevokeKey keyView={k} />
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
