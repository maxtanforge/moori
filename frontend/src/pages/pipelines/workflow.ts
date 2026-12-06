import type { Environment } from '../../shared/pipelines/data';

export function actionsDeployStep(target: Pick<Environment, 'kind' | 'project' | 'target'>) {
  const compose = target.kind === 'compose';
  const publication = compose ? `
    file="\${MOORI_COMPOSE_FILE:-compose.yaml}"
    images="\${MOORI_IMAGES:-}"
    if [ -z "$images" ]; then
      : "\${MOORI_IMAGE:?Set the full pushed image reference with its digest}"
      images=$(jq -nc --arg service "\${MOORI_SERVICE:-web}" --arg image "$MOORI_IMAGE" '{($service):$image}')
    fi
    release="\${MOORI_RELEASE:-$key}"
    publication=$(jq -nc --arg project "$project" --arg target "$target" --arg id "$release" --rawfile compose "$file" --argjson images "$images" '{project:$project,target:$target,id:$id,compose:$compose,images:$images}')
    api -H 'Content-Type: application/json' --data "$publication" "$base/api/v1/releases" >/dev/null
    payload=$(jq -nc --arg project "$project" --arg target "$target" --arg release "$release" '{project:$project,target:$target,release:$release}')` : `
    : "\${MOORI_IMAGE:?Set the full pushed image reference with its digest}"
    payload=$(jq -nc --arg project "$project" --arg target "$target" --arg image "$MOORI_IMAGE" '
      {project:$project,target:$target,image:$image} |
      (def values: try (fromjson | if type == "object" then . else error("") end) catch error("Invalid Moori configuration JSON object");
      (if (env.MOORI_ENVIRONMENT_JSON // "") != "" then .environment = ((.environment // {}) + (env.MOORI_ENVIRONMENT_JSON | values)) else . end)
      | (if (env.MOORI_LABELS_JSON // "") != "" then .labels = ((.labels // {}) + (env.MOORI_LABELS_JSON | values)) else . end))')`;
  return `- name: Deploy with Moori
  env:
    MOORI_URL: \${{ secrets.MOORI_URL }}
    MOORI_TOKEN: \${{ secrets.MOORI_TOKEN }}${compose ? '' : `
    MOORI_ENVIRONMENT_JSON: \${{ secrets.MOORI_ENVIRONMENT_JSON }}
    MOORI_LABELS_JSON: \${{ secrets.MOORI_LABELS_JSON }}`}
  run: |
    set -eu
    : "\${MOORI_URL:?Set the MOORI_URL secret}" "\${MOORI_TOKEN:?Set the MOORI_TOKEN secret}"
    base="\${MOORI_URL%/}"
    url="$base/api/v1/${compose ? 'deployments' : 'container-deployments'}"
    api() {
      curl --fail-with-body --silent --show-error --max-time 30 -H "Authorization: Bearer $MOORI_TOKEN" "$@"
    }
    project="\${MOORI_PROJECT:-${target.project}}"
    target="\${MOORI_TARGET:-${target.target}}"
    key="\${MOORI_DELIVERY_KEY:-}"
    if [ -z "$key" ]; then
      : "\${GITHUB_RUN_ID:?Set MOORI_DELIVERY_KEY for this CI}"
      : "\${GITHUB_SERVER_URL:?}" "\${GITHUB_REPOSITORY:?}" "\${GITHUB_JOB:?}"
      checksum=$(printf '%s\\n' "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID" "$GITHUB_JOB" "$project" "$target" | sha256sum)
      key="ci-\${checksum%% *}"
    fi${publication}
    result=$(printf '%s' "$payload" | api -H 'Content-Type: application/json' -H "Idempotency-Key: $key" --data-binary @- "$url")
    id=$(printf '%s' "$result" | jq -er .id)
    deadline=$(($(date +%s) + 600))
    while [ "$(date +%s)" -lt "$deadline" ]; do
      result=$(api "$url/$id")
      state=$(printf '%s' "$result" | jq -er .state)
      printf '%s: %s\\n' "$id" "$state"
      case "$state" in
        succeeded) exit 0 ;;
        failed|uncertain|canceled|abandoned|needs_attention) printf '%s\\n' "$result" | jq -r '.error // .state' >&2; exit 1 ;;
      esac
      sleep 5
    done
    printf 'Timed out waiting for %s\\n' "$id" >&2
    exit 1`;
}
