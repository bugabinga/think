#!/bin/sh
set -eu
api=https://toad.bugabinga.net/v1/services/think
auth=$(mktemp)
trap 'rm -f "$auth"' EXIT
printf 'Authorization: Bearer %s\n' "$TOAD_TOKEN" > "$auth"
unset TOAD_TOKEN
toad() { curl -fsS -H "@$auth" "$@"; }

toad -X PUT -H 'Content-Type: application/kdl' --data-binary @toad.kdl "$api" >/dev/null
state=$(toad "$api")
repo=$(printf '%s' "$state" | jq -er .definition.image)
headers=$(curl -fsSI -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json' \
  "https://${repo%%/*}/v2/${repo#*/}/manifests/$CI_REV")
digest=$(printf '%s\n' "$headers" | tr -d '\r' | awk 'tolower($1) == "docker-content-digest:" {print $2}')
printf '%s\n' "$digest" | grep -Eq '^sha256:[0-9a-f]{64}$' || { echo "Missing digest for $repo:$CI_REV" >&2; exit 1; }

if printf '%s' "$state" | jq -e --arg d "$digest" '.current.digest == $d and .inSync and (.stopped | not)' >/dev/null; then
  echo "Already serving $digest"
  exit 0
fi
body=$(printf '%s' "$state" | jq -ce --arg d "$digest" '{digest:$d, expectedGeneration:.generation, idempotencyKey:"\($d)@\(.generation)"}')
op=$(toad -X POST -H 'Content-Type: application/json' --data-binary "$body" "$api/deployments")
id=$(printf '%s' "$op" | jq -er .id)
while :; do
  op=$(toad "$api/operations/$id")
  phase=$(printf '%s' "$op" | jq -er .phase)
  case $phase in
    promoted) echo "Promoted $repo@$digest"; exit 0 ;;
    preparing|activating|probation|promoting|rolling-back) sleep 3 ;;
    *) echo "Deployment $id: $phase" >&2; exit 1 ;;
  esac
done
