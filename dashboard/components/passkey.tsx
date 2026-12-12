"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useState } from "react";
import {
  addMyPasskey,
  joinOptions,
  joinWithPasskey,
  myPasskeyOptions,
  passkeySignIn,
  passkeySignInOptions,
} from "@/app/people-actions";
import { Button } from "@/components/ui/button";

// The three places a person's device is asked for a passkey: signing in,
// adding a first one from a link, and adding another while signed in. The
// device does the checking (a fingerprint, a face or a PIN). The backend
// checks the answer.

// What the browser says when the person closed the prompt or it timed out.
const stopped = (err: unknown) =>
  err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError");

const already = (err: unknown) => err instanceof Error && err.name === "InvalidStateError";

// A name for a new passkey, from what the browser says it runs on. A label
// for a list, nothing more.
function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android device";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Linux/.test(ua)) return "Linux computer";
  return "Passkey";
}

function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );
}

export function PasskeySignIn() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const started = await passkeySignInOptions();
      if ("error" in started) return setError(started.error);
      const answer = await startAuthentication({ optionsJSON: started.options as never });
      // On success the action sends the browser to the dashboard.
      const result = await passkeySignIn(answer);
      if (result?.error) setError(result.error);
    } catch (err) {
      if (!stopped(err)) setError("Your device could not use a passkey here. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-4 grid gap-3">
      <Button
        type="button"
        size="lg"
        variant="outline"
        className="w-full"
        disabled={busy}
        onClick={go}
      >
        {busy ? "Waiting for your device…" : "Sign in with a passkey"}
      </Button>
      <Problem text={error} />
    </div>
  );
}

export function JoinWithPasskey({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const started = await joinOptions(token);
      if ("error" in started) return setError(started.error);
      const answer = await startRegistration({ optionsJSON: started.options as never });
      const result = await joinWithPasskey(token, answer, deviceName());
      if (result?.error) setError(result.error);
    } catch (err) {
      if (already(err)) setError("This device already has your passkey. Sign in with it.");
      else if (!stopped(err)) setError("Your device could not make a passkey. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-6 grid gap-3">
      <Button type="button" size="lg" className="w-full" disabled={busy} onClick={go}>
        {busy ? "Waiting for your device…" : "Add a passkey"}
      </Button>
      <Problem text={error} />
    </div>
  );
}

export function AddAnotherPasskey() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const started = await myPasskeyOptions();
      if ("error" in started) return setError(started.error);
      const answer = await startRegistration({ optionsJSON: started.options as never });
      const result = await addMyPasskey(answer, deviceName());
      if (result.error) setError(result.error);
    } catch (err) {
      if (already(err)) setError("This device already has your passkey.");
      else if (!stopped(err)) setError("Your device could not make a passkey. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2">
      <div>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={go}>
          {busy ? "Waiting for your device…" : "Add a passkey on this device"}
        </Button>
      </div>
      <Problem text={error} />
    </div>
  );
}
