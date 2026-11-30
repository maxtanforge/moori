#!/bin/sh
# Migrate the default Moori control data volume on a stopped Docker host.
set -eu
if [ "$#" -ne 3 ]; then
    echo "usage: sh scripts/migrate-volume.sh OLD_VOLUME NEW_VOLUME NEW_MOORI_IMAGE" >&2
    exit 2
fi
source_volume=$1
destination_volume=$2
image=$3
for name in "$source_volume" "$destination_volume"; do
    case "$name" in ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9_.-]*) echo "expected a Docker named volume" >&2; exit 2;; esac
done
if [ "$source_volume" = "$destination_volume" ]; then
    echo "choose a different destination volume" >&2
    exit 2
fi
docker volume inspect "$source_volume" >/dev/null
for name in "$source_volume" "$destination_volume"; do
    users=$(docker ps -q --filter "volume=$name")
    if [ -n "$users" ]; then
        echo "stop containers using volume $name before migration" >&2
        exit 1
    fi
done
docker volume create "$destination_volume" >/dev/null
docker run --rm -i --network none --user 0:0 --entrypoint /bin/sh \
    --mount "type=volume,src=$source_volume,dst=/old,readonly,volume-nocopy" \
    --mount "type=volume,src=$destination_volume,dst=/new,volume-nocopy" \
    "$image" -se <<'MIGRATE'
umask 077
stage=/new/.moori-volume-migration
test -f /old/moori.db && test ! -L /old/moori.db || { echo "expected regular /old/moori.db" >&2; exit 1; }
mkdir "$stage" || { echo "destination has migration staging data" >&2; exit 1; }
trap 'rm -rf -- "$stage"' EXIT
for path in /new/* /new/.[!.]* /new/..?*; do
    [ "$path" = "$stage" ] && continue
    if [ -e "$path" ] || [ -L "$path" ]; then echo "destination volume must be empty" >&2; exit 1; fi
done
mkdir "$stage/source" "$stage/files"
for path in /old/* /old/.[!.]* /old/..?*; do
    [ -e "$path" ] || [ -L "$path" ] || continue
    case "${path##*/}" in
        moori.db|moori.db-wal|moori.db-shm|moori.db-journal) cp -a "$path" "$stage/source/" ;;
        .moori-serve.lock) ;;
        *) cp -a "$path" "$stage/files/" ;;
    esac
done
# SQLite may need a writable WAL index. Work on the stopped copy, keeping the source read-only.
moori migrate-db -from "$stage/source/moori.db" -out "$stage/moori.db"
chown "$(stat -c '%u:%g' /old/moori.db)" "$stage/moori.db"
chmod "$(stat -c '%a' /old/moori.db)" "$stage/moori.db"
chown "$(stat -c '%u:%g' /old)" /new
chmod "$(stat -c '%a' /old)" /new
for path in "$stage"/files/* "$stage"/files/.[!.]* "$stage"/files/..?*; do
    [ -e "$path" ] || [ -L "$path" ] || continue
    mv "$path" /new/
done
mv "$stage/moori.db" /new/moori.db
MIGRATE
echo "Migration complete. Use the new volume: $destination_volume"
