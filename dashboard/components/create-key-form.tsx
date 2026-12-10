"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { createKey, type KeyState } from "@/app/actions";
import { NewKey } from "@/components/new-key";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const ROLES = [
  { value: "agent", label: "Agent: asks for decisions from agent code" },
  { value: "admin", label: "Admin: runs this organisation through the API" },
  { value: "gateway", label: "Gateway: for a Riskbound gateway, bound to agents" },
  { value: "feed", label: "Feed: for a security tool, reads the feed and nothing else" },
];

const SELECT = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";

// `agents` are the registered agents an agent key can be made for.
// `boundOnly` is whether the organisation refuses a key for any agent.
export function CreateKeyForm({ agents, boundOnly }: { agents: string[]; boundOnly: boolean }) {
  const [state, action, pending] = useActionState<KeyState, FormData>(createKey, {});
  const [role, setRole] = useState("agent");
  return (
    <div className="grid gap-4">
      <form action={action} className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <div className="grid gap-2">
          <Label htmlFor="key-name">Name</Label>
          <Input
            id="key-name"
            name="name"
            required
            maxLength={200}
            placeholder="support-bot in production"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="key-role">Role</Label>
          <select
            id="key-role"
            name="role"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className={SELECT}
          >
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Making…" : "Make key"}
        </Button>
        {role === "agent" && (
          <div className="grid gap-2 md:col-span-3">
            <Label htmlFor="key-agent">For agent</Label>
            <select
              id="key-agent"
              name="agent"
              required={boundOnly}
              defaultValue={agents[0] ?? ""}
              className={`${SELECT} md:max-w-sm`}
            >
              {agents.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
              {!boundOnly && <option value="">Any agent (not bound)</option>}
            </select>
            <p className="text-xs text-muted-foreground">
              The key works for this agent and no other: it cannot ask, report or record as another
              agent. Fixed once made.{" "}
              {agents.length === 0 && (
                <>
                  No agent is registered yet. Add one on the{" "}
                  <Link href="/agents" className="underline underline-offset-4">
                    Agents
                  </Link>{" "}
                  page first.
                </>
              )}
            </p>
          </div>
        )}
        {role === "gateway" && (
          <div className="grid gap-2 md:col-span-3">
            <Label htmlFor="key-agents">Agents</Label>
            <Input
              id="key-agents"
              name="agents"
              required
              spellCheck={false}
              placeholder="support-bot, billing-bot"
            />
            <p className="text-xs text-muted-foreground">
              Registered agents this gateway may act for. Fixed once made: a change is a new key.
            </p>
          </div>
        )}
      </form>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      {state.created && <NewKey name={state.created.name} value={state.created.key} />}
    </div>
  );
}
