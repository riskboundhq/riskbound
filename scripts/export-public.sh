#!/usr/bin/env bash
# Makes a clean public copy of this repository: a new git repository with
# one commit and no history, from the current tree, minus ignored and
# internal files. Then it checks the copy for secrets and internal details,
# and fails if it finds any.
#
#   scripts/export-public.sh <target-folder>
#   scripts/export-public.sh --allow-dirty <target-folder>
#
# The target folder must not exist yet, or be empty, and must be outside
# this repository. Nothing is pushed anywhere.
#
# What goes in: every file git tracks, plus untracked files that are not
# ignored. A dirty working tree is refused unless --allow-dirty is given,
# so by default the export is exactly the committed tree.
#
# What stays out: everything in .gitignore (node_modules, .env files, ops/,
# CLAUDE.local.md) and the paths in INTERNAL_PATHS below, even if tracked.
#
# ee/ goes out too, unchanged, under its own commercial licence (open core,
# docs/adr/0018). The copy must hold ee/LICENSE, every file of ee/ must be
# byte for byte the committed one, and no file outside ee/ may import from
# it.
#
# Checks on the copy, all must pass:
#   1. Generic patterns that should never be public: home folder paths,
#      AWS access key ids, real AWS account ids in ARNs, and emails outside
#      the allowed example domains.
#   2. The private denylist, if there is one: ops/denylist.txt (untracked),
#      or the file named by EXPORT_DENYLIST. One extended regex per line,
#      matched without case. It holds the operator's own account ids, IPs
#      and names, which is why it is not in the repository.
#   3. gitleaks on the files and on the new commit, with .gitleaks.toml.
#
# The commit author is "Riskbound Authors <hello@riskbound.ai>" unless
# EXPORT_AUTHOR_NAME and EXPORT_AUTHOR_EMAIL are set. Your own git identity
# is never used.
#
# Exit codes: 0 clean, 1 a check failed, 2 bad usage.
set -euo pipefail

# Paths never exported, even when tracked. Folders end with a slash.
INTERNAL_PATHS=(
  "ops/"
  ".claude/"
  "CLAUDE.local.md"
)

# Email domains that may appear in the export.
ALLOWED_EMAIL_DOMAINS='example\.com|example\.org|example\.net|[a-z0-9.-]+\.test|riskbound\.ai|users\.noreply\.github\.com'

# Example AWS account ids from AWS documentation, allowed in tests.
ALLOWED_AWS_ACCOUNTS='111122223333|123456789012|000000000000'

usage() {
  echo "usage: $0 [--allow-dirty] <target-folder>" >&2
  exit 2
}

allow_dirty=0
target=""
for arg in "$@"; do
  case "$arg" in
    --allow-dirty) allow_dirty=1 ;;
    -h | --help) usage ;;
    -*) echo "unknown option: $arg" >&2; usage ;;
    *) [ -z "$target" ] || usage; target="$arg" ;;
  esac
done
[ -n "$target" ] || usage

command -v git >/dev/null || { echo "git is not installed" >&2; exit 2; }
command -v gitleaks >/dev/null || {
  echo "gitleaks is not installed. It is required: https://github.com/gitleaks/gitleaks" >&2
  exit 2
}

source_root=$(git rev-parse --show-toplevel)
cd "$source_root"

if [ "$allow_dirty" -eq 0 ] && [ -n "$(git status --porcelain)" ]; then
  echo "The working tree has uncommitted changes. Commit them, or pass --allow-dirty." >&2
  exit 2
fi

mkdir -p "$target"
target=$(cd "$target" && pwd -P)
case "$target/" in
  "$(pwd -P)/"*) echo "The target must be outside this repository: $target" >&2; exit 2 ;;
esac
if [ -n "$(ls -A "$target")" ]; then
  echo "The target folder is not empty: $target" >&2
  exit 2
fi

is_internal() {
  local path=$1 internal
  for internal in "${INTERNAL_PATHS[@]}"; do
    case "$internal" in
      */) case "$path" in "$internal"* | */"$internal"*) return 0 ;; esac ;;
      *) case "$path" in "$internal" | */"$internal") return 0 ;; esac ;;
    esac
  done
  return 1
}

# 1. Copy the files.
list=$(mktemp)
trap 'rm -f "$list"' EXIT
count=0
skipped=0
while IFS= read -r -d '' path; do
  # A tracked file deleted in the working tree is not exported.
  [ -e "$path" ] || [ -L "$path" ] || continue
  if is_internal "$path"; then
    echo "  left out (internal): $path"
    skipped=$((skipped + 1))
    continue
  fi
  printf '%s\0' "$path" >>"$list"
  count=$((count + 1))
done < <(git ls-files -z --cached --others --exclude-standard)

tar --null -cf - -T "$list" | tar -xf - -C "$target"
echo "Copied $count files to $target ($skipped internal files left out)."

# 2. Check the copy.
failed=0
fail() {
  echo
  echo "FAILED: $1"
  failed=1
}

cd "$target"

# ee/: present with its licence, and unchanged. A tree without ee/ is the
# Community-only tree and is exported as it is.
if [ -d "$source_root/ee" ]; then
  if [ ! -f ee/LICENSE ]; then
    fail "ee/ is exported without ee/LICENSE"
  elif ! cmp -s ee/LICENSE "$source_root/ee/LICENSE"; then
    fail "ee/LICENSE in the export differs from the source"
  fi
  changed=$(cd "$source_root" && git ls-files -z --cached --others --exclude-standard -- ee |
    while IFS= read -r -d '' f; do
      [ -e "$f" ] || continue
      cmp -s "$f" "$target/$f" || echo "$f"
    done)
  [ -z "$changed" ] || { fail "ee/ files missing or changed in the export"; echo "$changed"; }
  grep -qE 'ee/' NOTICE 2>/dev/null || fail "NOTICE does not name the ee/ exception"
  echo "ee/ exported unchanged with its commercial licence."
fi
hits=$(grep -rnIlE "(from[[:space:]]+|import\(|require\()['\"][^'\"]*\bee/(src|test|scripts|dashboard)\b" \
  --include='*.ts' --include='*.tsx' --include='*.mts' --include='*.js' --include='*.mjs' . |
  grep -v '^\./ee/' || true)
[ -z "$hits" ] || { fail "files outside ee/ import from ee/"; echo "$hits"; }

hits=$(grep -rnIE '/User[s]/[A-Za-z0-9._-]+' . || true)
[ -z "$hits" ] || { fail "home folder paths"; echo "$hits"; }

hits=$(grep -rnIE 'A(KIA|SIA)[0-9A-Z]{16}' . || true)
[ -z "$hits" ] || { fail "AWS access key ids"; echo "$hits"; }

hits=$(grep -rnIoE 'arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:[0-9]{12}' . |
  grep -vE ":($ALLOWED_AWS_ACCOUNTS)\$" || true)
[ -z "$hits" ] || { fail "AWS account ids in ARNs"; echo "$hits"; }

hits=$(grep -rnIoE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' --exclude='package-lock.json' . |
  grep -viE "@($ALLOWED_EMAIL_DOMAINS)\$" |
  grep -vE '@(types|nestjs|riskbound|modelcontextprotocol|cedar-policy|eslint|vitest|aws-sdk|smithy|opentelemetry|electric-sql|playwright|next|tailwindcss|radix-ui)/' || true)
[ -z "$hits" ] || { fail "email addresses outside the allowed domains"; echo "$hits"; }

denylist=${EXPORT_DENYLIST:-$source_root/ops/denylist.txt}
if [ -f "$denylist" ]; then
  patterns=$(grep -vE '^\s*(#|$)' "$denylist" || true)
  if [ -n "$patterns" ]; then
    hits=$(grep -rnIiE -f <(printf '%s\n' "$patterns") . || true)
    [ -z "$hits" ] || { fail "internal details from the private denylist"; echo "$hits"; }
    echo "Checked against $(printf '%s\n' "$patterns" | wc -l | tr -d ' ') denylist patterns."
  fi
else
  echo "No private denylist found (ops/denylist.txt or EXPORT_DENYLIST). Only generic checks ran."
fi

# 3. One commit, no history, not under your own identity.
author_name=${EXPORT_AUTHOR_NAME:-Riskbound Authors}
author_email=${EXPORT_AUTHOR_EMAIL:-hello@riskbound.ai}
export GIT_AUTHOR_NAME="$author_name" GIT_AUTHOR_EMAIL="$author_email"
export GIT_COMMITTER_NAME="$author_name" GIT_COMMITTER_EMAIL="$author_email"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q -b main
git add -A
git -c commit.gpgsign=false -c core.hooksPath=/dev/null \
  commit -q -s -m "Initial public release of Riskbound"
echo "Made one commit: $(git log --format='%h %an <%ae> %s')"

config=()
[ -f .gitleaks.toml ] && config=(--config .gitleaks.toml)
if ! gitleaks dir . "${config[@]}" --redact --no-banner --log-level warn; then
  fail "gitleaks found secrets in the files"
fi
if ! gitleaks git . "${config[@]}" --redact --no-banner --log-level warn; then
  fail "gitleaks found secrets in the commit"
fi

echo
if [ "$failed" -ne 0 ]; then
  echo "The export at $target is NOT clean. Fix the findings above, then run this again into an empty folder."
  exit 1
fi
echo "The export at $target is clean: one commit, no secrets found, no internal details found."
