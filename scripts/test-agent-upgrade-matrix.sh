#!/bin/sh
# Run against the local socket of a disposable Linux acceptance host.
set -eu
: "${MOORI_TEST_SOURCE:?set the source acceptance image repository@sha256 digest}"
: "${MOORI_TEST_TARGET:?set a different target digest in the same repository}"
export MOORI_TEST_SOURCE MOORI_TEST_TARGET
export DOCKER_HOST=unix:///var/run/docker.sock
cd "$(dirname "$0")/.."
if [ ! -d /opt/moori-agent ] || [ -n "$(ls -A /opt/moori-agent)" ]; then
    echo 'Provide an empty /opt/moori-agent on the acceptance host.' >&2
    exit 1
fi
runner_id=$(docker build -q -f - . <<'DOCKERFILE'
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal ./internal
RUN CGO_ENABLED=0 go test -c -tags moori_upgrade_acceptance -o /test ./internal/node/selfupgrade
FROM docker:28-cli
COPY --from=build /test /test
ENTRYPOINT ["/test","-test.run=^TestDockerSupervisor$","-test.v"]
DOCKERFILE
)
docker pull "$MOORI_TEST_SOURCE" >/dev/null
docker pull "$MOORI_TEST_TARGET" >/dev/null
run_case() {
    mode=$1
    decision=$2
    interruption=$3
    journal=$(docker volume create)
    echo "$mode $decision $interruption"
    if docker run --rm --mount "type=volume,source=$journal,target=/moori-upgrade" \
        --mount "type=bind,source=/opt/moori-agent,target=/opt/moori-agent" \
        --mount "type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock" \
        -e MOORI_TEST_SOURCE -e MOORI_TEST_TARGET -e "MOORI_TEST_JOURNAL=$journal" \
        -e "MOORI_TEST_INSTALL=$mode" -e "MOORI_TEST_DECISION=$decision" \
        -e "MOORI_TEST_INTERRUPTS=$interruption" "$runner_id"; then
        docker volume rm "$journal" >/dev/null
    else
        echo "Failed $mode $decision $interruption. Recovery journal volume: $journal" >&2
        exit 1
    fi
}
for mode in docker compose; do
    run_case "$mode" timeout ""
    for decision in commit rollback; do
        steps='pull disable-restart stop-source snapshot'
        if [ "$mode" = docker ]; then
            steps="$steps rename-source create name-candidate start wait-ready"
            if [ "$decision" = commit ]; then
                steps="$steps restore-restart"
            else
                steps="$steps stop-candidate restore-data restore-source check-source"
            fi
        else
            steps="$steps compose-version compose-up compose-wait"
            if [ "$decision" = rollback ]; then
                steps="$steps compose-stop-candidate compose-restore-version compose-restore-data compose-restore-up"
            fi
        fi
        for step in $steps; do
            run_case "$mode" "$decision" "before-$step"
            run_case "$mode" "$decision" "after-$step"
        done
    done
done
