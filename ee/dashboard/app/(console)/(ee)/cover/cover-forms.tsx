"use client";

import { useActionState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { money } from "@/lib/format";
import {
  activateCover,
  createCover,
  endCover,
  openClaim,
  stepClaim,
  type CoverState,
} from "@/lib/ee/cover-actions";
import type { Claim, Cover } from "@/lib/ee/cover";

// Enterprise: commercial licence, see ee/LICENSE.
//
// The forms of the Cover page (ADR 0044).

const SELECT = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";

function Said({ state }: { state: CoverState }) {
  if (state.error) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {state.error}
      </p>
    );
  }
  if (state.done) return <p className="text-xs text-muted-foreground">{state.done}</p>;
  return null;
}

export function CoverForm({ agents }: { agents: string[] }) {
  const [state, action, pending] = useActionState<CoverState, FormData>(createCover, {});
  return (
    <form action={action} className="grid gap-4" data-testid="new-cover">
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid gap-2">
          <Label htmlFor="cover-name">Name</Label>
          <Input id="cover-name" name="name" required maxLength={120} autoComplete="off" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-provider">Provider that gives the guarantee</Label>
          <Input id="cover-provider" name="provider" required maxLength={120} autoComplete="off" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-reference">Their number for it</Label>
          <Input
            id="cover-reference"
            name="provider_reference"
            maxLength={120}
            autoComplete="off"
            placeholder="Can wait until it comes into force"
          />
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid gap-2">
          <Label htmlFor="cover-agent">Agent</Label>
          <select id="cover-agent" name="agent" required className={SELECT}>
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-tool">Tool</Label>
          <Input
            id="cover-tool"
            name="tool"
            required
            maxLength={120}
            autoComplete="off"
            spellCheck={false}
            placeholder="refund"
            className="font-mono"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-currency">Currency</Label>
          <Input id="cover-currency" name="currency" required maxLength={8} placeholder="USD" />
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-4">
        <div className="grid gap-2">
          <Label htmlFor="cover-per-action">Most paid for one action</Label>
          <Input
            id="cover-per-action"
            name="per_action"
            required
            inputMode="decimal"
            placeholder="500.00"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-term">Most paid over the term</Label>
          <Input id="cover-term" name="term" required inputMode="decimal" placeholder="10000.00" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-excess">Excess you keep on each loss</Label>
          <Input id="cover-excess" name="excess" inputMode="decimal" placeholder="0" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-fee">Fee, % of value guaranteed</Label>
          <Input id="cover-fee" name="fee_percent" required inputMode="decimal" placeholder="1.5" />
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-4">
        <div className="grid gap-2">
          <Label htmlFor="cover-starts">First day</Label>
          <Input id="cover-starts" name="starts_on" type="date" required />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-ends">Last day</Label>
          <Input id="cover-ends" name="ends_on" type="date" required />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cover-claim-days">Days to claim after an action</Label>
          <Input id="cover-claim-days" name="claim_days" inputMode="numeric" placeholder="90" />
        </div>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="requires_proven_agent" />
          Only actions where the agent&apos;s name was proven by its key
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="requires_gateway" />
          Only actions that came through the gateway
        </label>
      </div>
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save as a draft"}
        </Button>
      </div>
      <Said state={state} />
    </form>
  );
}

export function CoverActions({ cover }: { cover: Cover }) {
  const [live, activate, activating] = useActionState<CoverState, FormData>(activateCover, {});
  const [ended, end, ending] = useActionState<CoverState, FormData>(endCover, {});
  if (cover.status === "draft") {
    return (
      <div className="flex flex-col items-end gap-1">
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="outline">
              Bring into force
            </Button>
          }
          title="Bring this cover into force?"
          description={`You are saying that ${cover.provider} agreed to these terms. Riskbound does not check that. The terms go on the signed record and cannot be changed afterwards, only ended. It covers actions from now on, never earlier ones.`}
          confirm="Bring into force"
          action={activate}
          pending={activating}
        >
          <input type="hidden" name="id" value={cover.id} />
          <div className="grid gap-2">
            <Label htmlFor={`ref-${cover.id}`}>
              {cover.provider}&apos;s number for these terms
            </Label>
            <Input
              id={`ref-${cover.id}`}
              name="provider_reference"
              defaultValue={cover.providerReference ?? ""}
              required
              maxLength={120}
              autoComplete="off"
            />
          </div>
        </ConfirmDialog>
        <Said state={live} />
      </div>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        {/* A plain link: the download is a file, not a page. */}
        <a
          href={`/cover/file?statement=${cover.id}`}
          download
          className="text-sm underline underline-offset-4"
        >
          Statement
        </a>
        {cover.status === "active" && (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                End
              </Button>
            }
            title="End this cover now?"
            description="Actions from now on are not covered. Losses from actions that ran while it was in force can still be claimed for, inside its claim period. It cannot be brought back: write another."
            confirm="End cover"
            destructive
            action={end}
            pending={ending}
          >
            <input type="hidden" name="id" value={cover.id} />
          </ConfirmDialog>
        )}
      </div>
      <Said state={ended} />
    </div>
  );
}

export interface ClaimableLoss {
  id: string;
  label: string;
}

export function OpenClaimForm({ losses }: { losses: ClaimableLoss[] }) {
  const [state, action, pending] = useActionState<CoverState, FormData>(openClaim, {});
  return (
    <form
      action={action}
      className="grid gap-4 md:grid-cols-[2fr_2fr_auto] md:items-end"
      data-testid="open-claim"
    >
      <div className="grid gap-2">
        <Label htmlFor="claim-loss">Loss</Label>
        <select id="claim-loss" name="loss_id" required className={SELECT}>
          {losses.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="claim-note">Note</Label>
        <Input id="claim-note" name="note" maxLength={2000} autoComplete="off" />
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? "Checking…" : "Open a claim"}
      </Button>
      <div className="md:col-span-3">
        <Said state={state} />
      </div>
    </form>
  );
}

export function ClaimActions({ claim }: { claim: Claim }) {
  const [state, action, pending] = useActionState<CoverState, FormData>(stepClaim, {});
  const hidden = (step: string) => (
    <>
      <input type="hidden" name="id" value={claim.id} />
      <input type="hidden" name="step" value={step} />
    </>
  );
  const file = (
    <a
      href={`/cover/file?claim=${claim.id}`}
      download
      className="text-sm underline underline-offset-4"
    >
      Claim file
    </a>
  );
  const withdraw = (
    <ConfirmDialog
      trigger={
        <Button size="sm" variant="outline">
          Withdraw
        </Button>
      }
      title="Withdraw this claim?"
      description="It stays on the record as withdrawn. You can open another claim for the same loss."
      confirm="Withdraw claim"
      action={action}
      pending={pending}
    >
      {hidden("withdraw")}
    </ConfirmDialog>
  );
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {file}
        {claim.status === "open" && (
          <>
            {claim.supported && (
              <ConfirmDialog
                trigger={<Button size="sm">Send</Button>}
                title={`Send this claim to ${claim.provider}?`}
                description={`The checks run once more and are then fixed at ${money(claim.claimedMinor, claim.currency)} or what the record then supports. Riskbound does not send anything to ${claim.provider}: download the claim file and send it yourself. The file holds the action as the agent sent it, parameters included, so read it first.`}
                confirm="Mark as sent"
                action={action}
                pending={pending}
              >
                {hidden("submit")}
              </ConfirmDialog>
            )}
            {!claim.supported && (
              <form action={action}>
                {hidden("submit")}
                <Button type="submit" size="sm" variant="outline" disabled={pending}>
                  Check again
                </Button>
              </form>
            )}
            {withdraw}
          </>
        )}
        {claim.status === "submitted" && withdraw}
      </div>
      {claim.status === "submitted" && (
        <form action={action} className="flex flex-wrap items-end justify-end gap-2">
          <input type="hidden" name="id" value={claim.id} />
          <div className="grid gap-1">
            <Label htmlFor={`cref-${claim.id}`} className="text-xs">
              Their claim number
            </Label>
            <Input
              id={`cref-${claim.id}`}
              name="provider_reference"
              required
              maxLength={120}
              autoComplete="off"
              className="h-8 w-32"
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor={`agreed-${claim.id}`} className="text-xs">
              Agreed to pay
            </Label>
            <Input
              id={`agreed-${claim.id}`}
              name="agreed"
              inputMode="decimal"
              defaultValue={(claim.claimedMinor / 100).toFixed(2)}
              className="h-8 w-24"
            />
          </div>
          <Button type="submit" name="step" value="accepted" size="sm" disabled={pending}>
            Accepted
          </Button>
          <Button
            type="submit"
            name="step"
            value="declined"
            size="sm"
            variant="outline"
            disabled={pending}
          >
            Declined
          </Button>
        </form>
      )}
      {claim.status === "accepted" && (
        <form action={action} className="flex items-end justify-end gap-2">
          {hidden("paid")}
          <div className="grid gap-1">
            <Label htmlFor={`paid-${claim.id}`} className="text-xs">
              Paid
            </Label>
            <Input
              id={`paid-${claim.id}`}
              name="paid"
              inputMode="decimal"
              defaultValue={((claim.agreedMinor ?? 0) / 100).toFixed(2)}
              className="h-8 w-24"
            />
          </div>
          <Button type="submit" size="sm" disabled={pending}>
            Mark as paid
          </Button>
        </form>
      )}
      <Said state={state} />
    </div>
  );
}
