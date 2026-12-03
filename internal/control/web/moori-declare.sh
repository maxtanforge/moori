#!/bin/sh
set -eu
: "${MOORI_TOKEN:?Set the MOORI_TOKEN secret}" "${MOORI_URL:?Set MOORI_URL}"
base=${MOORI_URL%/}
config=${MOORI_CONFIG:-deploy/moori.json}
kind=$(jq -er '.kind' "$config")
project=$(jq -er '.project' "$config")
target=$(jq -er '.target' "$config")
source=${MOORI_SOURCE:-}
if [ -z "$source" ]; then
  source="${GITHUB_SERVER_URL:?}/${GITHUB_REPOSITORY:?}"
fi
number=${MOORI_RUN_NUMBER:-${GITHUB_RUN_NUMBER:?Set MOORI_RUN_NUMBER for this CI}}
key=${MOORI_DELIVERY_KEY:-}
if [ -z "$key" ]; then
  checksum=$(printf '%s\n' "$source" "${GITHUB_RUN_ID:?}" "${GITHUB_JOB:?}" "$project" "$target" | sha256sum)
  key="ci-${checksum%% *}"
fi
run_url=${MOORI_RUN_URL:-}
if [ -z "$run_url" ] && [ -n "${GITHUB_RUN_ID:-}" ]; then
  run_url="$source/actions/runs/$GITHUB_RUN_ID"
fi
payload=$(jq -c --arg src "$source" --argjson number "$number" --arg commit "${MOORI_COMMIT:-${GITHUB_SHA:-}}" --arg url "$run_url" '. + {source:$src,run_number:$number,commit:$commit,run_url:$url}' "$config")
if [ -n "${MOORI_EXPECTED_REVISION:-}" ]; then
  payload=$(printf '%s' "$payload" | jq -c --argjson revision "$MOORI_EXPECTED_REVISION" '. + {expected_revision:$revision}')
fi
case "$kind" in
  container)
    : "${MOORI_IMAGE:?Set the full image reference with the digest returned by the push}"
    payload=$(printf '%s' "$payload" | jq -c --arg image "$MOORI_IMAGE" '. + {image:$image}')
    payload=$(printf '%s' "$payload" | jq -c 'def values: try (fromjson | if type == "object" then . else error("") end) catch error("Invalid Moori configuration JSON object");
      (if (env.MOORI_ENVIRONMENT_JSON // "") != "" then .environment = ((.environment // {}) + (env.MOORI_ENVIRONMENT_JSON | values)) else . end)
      | (if (env.MOORI_LABELS_JSON // "") != "" then .labels = ((.labels // {}) + (env.MOORI_LABELS_JSON | values)) else . end)')
    status_path=container-deployments ;;
  compose)
    images=${MOORI_IMAGES:-}
    if [ -z "$images" ]; then
      images=$(jq -nc --arg service "${MOORI_SERVICE:-web}" --arg image "${MOORI_IMAGE:?Set MOORI_IMAGE or MOORI_IMAGES}" '{($service):$image}')
    fi
    payload=$(printf '%s' "$payload" | jq -c --rawfile compose "${MOORI_COMPOSE_FILE:-compose.yaml}" --argjson images "$images" '. + {compose:$compose,images:$images}')
    status_path=deployments ;;
  *) printf 'Unknown deployment kind: %s\n' "$kind" >&2; exit 1 ;;
esac
api() {
  curl --fail-with-body --silent --show-error --max-time 30 -H "Authorization: Bearer $MOORI_TOKEN" "$@"
}
if ! result=$(printf '%s' "$payload" | api -H 'Content-Type: application/json' -H "Idempotency-Key: $key" --data-binary @- "$base/api/v1/ci/declarations"); then
  printf '%s\n' "$result" >&2
  exit 1
fi
id=$(printf '%s' "$result" | jq -er '.id | select(test("^[A-Za-z0-9_-]+$"))')
printf 'Deployment %s · %s%s\n' "$id" "$base" "$(printf '%s' "$result" | jq -er .console_url)"
deadline=$(($(date +%s) + 600))
while [ "$(date +%s)" -lt "$deadline" ]; do
  result=$(api "$base/api/v1/$status_path/$id")
  state=$(printf '%s' "$result" | jq -er .state)
  reason=$(printf '%s' "$result" | jq -r '.waiting_reason // empty')
  printf '%s: %s%s\n' "$id" "$state" "${reason:+ · $reason}"
  case "$state" in
    succeeded) exit 0 ;;
    failed|uncertain|canceled|abandoned|needs_attention) printf '%s' "$result" | jq -r '.error // .state' >&2; exit 1 ;;
  esac
  sleep 5
done
printf 'Timed out waiting for %s; check its deployment record.\n' "$id" >&2
exit 1
