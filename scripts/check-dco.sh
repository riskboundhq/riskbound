#!/bin/sh
# Checks that every non-merge commit in BASE..HEAD is signed off by its
# author, under the Developer Certificate of Origin (CONTRIBUTING.md).
#   sh scripts/check-dco.sh <base> <head>
# Exits 1 and lists the commits that fail.
set -eu

base=${1:?usage: check-dco.sh <base> <head>}
head=${2:?usage: check-dco.sh <base> <head>}

failed=0
for sha in $(git rev-list --no-merges "$base..$head"); do
  author=$(git log -1 --format='%an <%ae>' "$sha")
  if git log -1 --format='%(trailers:key=Signed-off-by,valueonly)' "$sha" | grep -qxF "$author"; then
    continue
  fi
  echo "Not signed off by its author ($author): $(git log -1 --format='%h %s' "$sha")"
  failed=1
done

if [ "$failed" -ne 0 ]; then
  echo
  echo "Every commit needs 'Signed-off-by: Your Name <you@example.com>' matching its author."
  echo "Fix the branch with: git rebase --signoff $base && git push --force-with-lease"
  exit 1
fi
echo "Every commit is signed off."
