#!/bin/sh
# Generates and uploads the deploy secrets to GitHub, without printing any of
# them. Run once from your own machine, signed in with gh:
#   sh deploy/set-secrets.sh
#
# Sets SSH_PRIVATE_KEY for the repository, and for each of staging and
# production: POSTGRES_PASSWORD, POSTGRES_APP_PASSWORD, REDIS_PASSWORD and
# EVIDENCE_SIGNING_KEY. Secrets that already exist are kept, so running it
# again on a set-up repository adds only the ones that are new.
# The evidence public keys go to ~/.riskbound/, for checking exports later.
#
# It refuses to replace a secret that already exists: a new Postgres password
# does not match a database that was created with the old one. Pass --force
# only before the first deploy.
#
# It sets the secrets on the GitHub repository this checkout belongs to.
# Set RISKBOUND_REPO=owner/name to choose another one.
# The deploy key is ~/.ssh/riskbound-deploy. Set RISKBOUND_SSH_KEY to the
# path of another key file.
set -eu

ssh_key="${RISKBOUND_SSH_KEY:-$HOME/.ssh/riskbound-deploy}"
force=0
[ "${1:-}" = "--force" ] && force=1

command -v gh >/dev/null || { echo "gh is not installed" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is not installed" >&2; exit 1; }
command -v node >/dev/null || { echo "node is not installed" >&2; exit 1; }
repo=${RISKBOUND_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
[ -n "$repo" ] || { echo "cannot tell which repository; set RISKBOUND_REPO" >&2; exit 1; }
[ -f "$ssh_key" ] || { echo "missing $ssh_key" >&2; exit 1; }

exists() { # name [environment]
  if [ -n "${2:-}" ]; then
    gh secret list --repo "$repo" --env "$2" --json name -q '.[].name' | grep -qx "$1"
  else
    gh secret list --repo "$repo" --json name -q '.[].name' | grep -qx "$1"
  fi
}

should_set() { # name [environment]
  if exists "$@" && [ "$force" -eq 0 ]; then
    echo "  $1 ${2:+($2) }already set, kept"
    return 1
  fi
  return 0
}

echo "Repository $repo"
if should_set SSH_PRIVATE_KEY; then
  gh secret set SSH_PRIVATE_KEY --repo "$repo" < "$ssh_key" >/dev/null
  echo "  SSH_PRIVATE_KEY set"
fi

umask 077
mkdir -p "$HOME/.riskbound"

for env in staging production; do
  echo "Environment $env"
  for name in POSTGRES_PASSWORD POSTGRES_APP_PASSWORD REDIS_PASSWORD; do
    if should_set "$name" "$env"; then
      openssl rand -hex 32 | tr -d '\n' | gh secret set "$name" --repo "$repo" --env "$env" >/dev/null
      echo "  $name set"
    fi
  done
  if should_set EVIDENCE_SIGNING_KEY "$env"; then
    pub="$HOME/.riskbound/evidence-$env.pub.pem"
    node -e '
      const { generateKeyPairSync } = require("node:crypto");
      const fs = require("node:fs");
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      fs.writeFileSync(process.argv[1], publicKey.export({ type: "spki", format: "pem" }), { mode: 0o600 });
      process.stdout.write(privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
    ' "$pub" | gh secret set EVIDENCE_SIGNING_KEY --repo "$repo" --env "$env" >/dev/null
    echo "  EVIDENCE_SIGNING_KEY set, public key in $pub"
  fi
done

echo "Done. Nothing was printed or written except the public keys."
