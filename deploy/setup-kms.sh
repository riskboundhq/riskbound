#!/bin/sh
# Sets up evidence signing with AWS KMS for one environment, without
# printing any secret. Run it from your own machine, signed in to AWS as
# someone who may create KMS keys and IAM users, and to GitHub with gh:
#
#   AWS_PROFILE=<your profile> sh deploy/setup-kms.sh production
#
# It makes, and reuses if they are already there:
#   - a KMS key that can only sign (Ed25519), with the alias
#     alias/riskbound-<environment>-evidence. Its private half never leaves
#     KMS: nobody, us included, can read it out.
#   - an IAM user, riskbound-<environment>-evidence-signer, that may do two
#     things with that one key: sign, and read the public half.
#   - an access key for that user, put straight into the GitHub environment
#     as EVIDENCE_AWS_ACCESS_KEY_ID and EVIDENCE_AWS_SECRET_ACCESS_KEY.
# It sets the variables EVIDENCE_KMS_KEY_ID and EVIDENCE_AWS_REGION, and
# saves the public key to ~/.riskbound/, for checking exports later.
#
# It does NOT switch signing over. That is one more command, printed at the
# end, followed by a deploy. See "Signing with KMS" in docs/deployment.md
# for what the switch changes.
#
# Cost, from AWS's price list in December 2026: $1 a month for the key, and
# about $0.15 for every 10,000 signatures. Every event is one signature.
#
# Set RISKBOUND_REPO=owner/name to choose another repository, and
# AWS_REGION to choose a region other than us-east-1. Use the region the
# server is in: every write waits for one call to KMS.
set -eu

env_name="${1:-}"
case "$env_name" in
  staging | production) ;;
  *) echo "usage: sh deploy/setup-kms.sh <staging|production>" >&2; exit 2 ;;
esac

command -v aws >/dev/null || { echo "aws is not installed" >&2; exit 1; }
command -v gh >/dev/null || { echo "gh is not installed" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is not installed" >&2; exit 1; }

region="${AWS_REGION:-us-east-1}"
repo=${RISKBOUND_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
[ -n "$repo" ] || { echo "cannot tell which repository; set RISKBOUND_REPO" >&2; exit 1; }
account=$(aws sts get-caller-identity --query Account --output text)
alias_name="alias/riskbound-$env_name-evidence"
user="riskbound-$env_name-evidence-signer"

echo "AWS account  $account, region $region"
echo "Repository   $repo, environment $env_name"
echo "This makes a KMS key ($alias_name) and an IAM user ($user)."
printf 'Go on? [y/N] '
read -r answer
case "$answer" in y | Y | yes) ;; *) echo "Nothing was changed."; exit 0 ;; esac

# ---- The key. Reused if the alias is already there.
key_arn=$(aws kms describe-key --region "$region" --key-id "$alias_name" \
  --query KeyMetadata.Arn --output text 2>/dev/null || true)
if [ -n "$key_arn" ] && [ "$key_arn" != "None" ]; then
  echo "  KMS key already there, kept"
else
  key_arn=$(aws kms create-key --region "$region" \
    --key-spec ECC_NIST_EDWARDS25519 --key-usage SIGN_VERIFY \
    --description "Riskbound evidence signing, $env_name" \
    --tags "TagKey=riskbound,TagValue=$env_name" \
    --query KeyMetadata.Arn --output text)
  aws kms create-alias --region "$region" --alias-name "$alias_name" --target-key-id "$key_arn"
  echo "  KMS key made"
fi

# ---- The identity that may sign with it, and nothing else.
if aws iam get-user --user-name "$user" >/dev/null 2>&1; then
  echo "  IAM user already there, kept"
else
  aws iam create-user --user-name "$user" \
    --tags "Key=riskbound,Value=$env_name" >/dev/null
  echo "  IAM user made"
fi
policy=$(printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["kms:Sign","kms:GetPublicKey"],"Resource":"%s"}]}' "$key_arn")
aws iam put-user-policy --user-name "$user" --policy-name sign-evidence --policy-document "$policy"
echo "  policy set: sign and read the public key, on this key only"

# ---- Its access key, straight into GitHub. Never shown, never on disk.
have_secret() {
  gh secret list --repo "$repo" --env "$env_name" --json name -q '.[].name' | grep -qx "$1"
}
if have_secret EVIDENCE_AWS_ACCESS_KEY_ID && have_secret EVIDENCE_AWS_SECRET_ACCESS_KEY; then
  echo "  access key already in GitHub, kept"
else
  # An IAM user may hold two access keys. One that GitHub does not have is
  # of no use to anyone, so say so and stop.
  held=$(aws iam list-access-keys --user-name "$user" --query 'length(AccessKeyMetadata)' --output text)
  if [ "$held" != "0" ]; then
    echo "The IAM user already has an access key that GitHub does not hold." >&2
    echo "Delete it in IAM (it cannot be read back), then run this again." >&2
    exit 1
  fi
  made=$(aws iam create-access-key --user-name "$user" \
    --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text)
  printf '%s' "$made" | cut -f1 | tr -d '\n' |
    gh secret set EVIDENCE_AWS_ACCESS_KEY_ID --repo "$repo" --env "$env_name" >/dev/null
  printf '%s' "$made" | cut -f2 | tr -d '\n' |
    gh secret set EVIDENCE_AWS_SECRET_ACCESS_KEY --repo "$repo" --env "$env_name" >/dev/null
  made=""
  echo "  access key made and put in GitHub"
fi

gh variable set EVIDENCE_KMS_KEY_ID --repo "$repo" --env "$env_name" --body "$key_arn" >/dev/null
gh variable set EVIDENCE_AWS_REGION --repo "$repo" --env "$env_name" --body "$region" >/dev/null
echo "  variables set: EVIDENCE_KMS_KEY_ID, EVIDENCE_AWS_REGION"

# ---- The public half, for anyone who checks an export.
umask 077
mkdir -p "$HOME/.riskbound"
pub="$HOME/.riskbound/evidence-$env_name-kms-public.pem"
aws kms get-public-key --region "$region" --key-id "$key_arn" --query PublicKey --output text |
  openssl base64 -d -A | openssl pkey -pubin -inform DER -out "$pub"
echo "  public key in $pub"

cat <<EOF

Ready. Signing has not changed yet. To switch $env_name to this key:

  gh variable set EVIDENCE_SIGNER --repo $repo --env $env_name --body kms
  gh workflow run deploy.yml --repo $repo -f environment=$env_name

To go back: set EVIDENCE_SIGNER to local and deploy again. Events signed with
either key keep verifying.
EOF
