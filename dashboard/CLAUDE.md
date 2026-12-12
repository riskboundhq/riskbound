# Riskbound dashboard: project notes

Read `AGENTS.md` first. This is Next.js 16 with Cache Components on, and its
APIs differ from older versions. The docs are in `node_modules/next/dist/docs/`.

- **The admin key or SSO session token never reaches the browser.** It
  lives in the encrypted, httpOnly session cookie (`lib/session.ts`) and is
  used only in server code (`lib/api.ts`, `app/actions.ts`, `app/actions/`, the Enterprise
  SSO callback). Never pass it to a client component.
- **Every backend call sends `x-riskbound-client: dashboard`** (`CLIENT_HEADER`
  in `lib/api.ts`). A tenant that requires SSO refuses admin keys on it.
- **Every Server Action checks the session itself.** Actions can be called with
  a direct POST, so a hidden button proves nothing.
- **Nothing is cached.** This is a live control screen. Do not add `use cache`
  to anything that reads backend data.
- **Anything that reads the session goes inside `<Suspense>`.** That is a build
  error otherwise. The layout's shell renders without the session.
- **Do not read the clock during render** (the linter rejects it). Take the time
  in `lib/api.ts`, next to the data.
- **Stopping actions confirm first** (kill switch, kill agent). Releasing and
  pausing do not.
- The backend's response shapes are copied in `lib/types.ts`. A change to a
  backend route needs the matching change there.
- Run `npm run lint && npm run format:check && npm run typecheck && npm run build`
  before calling work done.
- **Enterprise pages live in `../ee/dashboard`**, not here. `scripts/ee-overlay.mjs`
  copies them into `(ee)` route groups and `lib/ee/` (git ignores both). Edit
  the source in `ee/dashboard`. Community files never import from `lib/ee/` or
  an `(ee)` folder: the dashboard must build without them (docs/adr/0018).
- The Alerts page (`app/(console)/alerts`) lists alerts and holds the rules
  form. The ranges in `components/alert-rules.tsx` match
  `src/modules/alerts/alerts.service.ts`; change both together.
- `components/policy-replay.tsx` is the replay panel, under the policy
  editor and on a stored version's page (docs/adr/0031). It only reads.
- Plain, short sentences in UI text and docs. No em-dash characters.
