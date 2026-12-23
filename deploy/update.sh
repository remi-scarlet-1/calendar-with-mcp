#!/usr/bin/env bash
# Updates a running Calendar to the newest commit of this clone's branch:
#   pull -> build -> stop -> snapshot the database -> start the new version -> check that it answers.
# If a step fails (or you press Ctrl-C), the old version is put back; once the new version has touched the
# database, the snapshot is put back too. Run it as a user who may use docker: deploy/update.sh
#
# The compose file is found the way docker compose does it: the nearest one in a folder above this clone
# (or set COMPOSE_FILE). SERVICE is the name of the service in it.
set -euo pipefail

SERVICE=${SERVICE:-calendar}
KEEP=10              # how many of these snapshots to keep (the server's daily backups are separate)
WAIT=${WAIT:-60}      # seconds the app gets to answer after a start

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DEPLOYED="$REPO/.git/deployed-commit"
STAGE=start          # start -> pulled -> stopped -> switched -> done
SNAPSHOT= OLD_COMMIT= OLD_IMAGE= NEW_IMAGE= OLDER_IMAGE= IMAGE=

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nupdate: %s\n' "$*" >&2; exit 1; }
repo() { git -C "$REPO" "$@"; }

# Runs a script from stdin in a one-off container of the service, with its settings and data.
in_app() { docker compose run --rm --no-deps -T "$SERVICE" node --input-type=module - "$@"; }

answers() {
  local end=$((SECONDS + WAIT))
  while ((SECONDS < end)); do
    if docker compose exec -T "$SERVICE" node -e \
      "fetch('http://127.0.0.1:'+(process.env.APP_PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
      </dev/null >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

snapshot() {
  in_app "$1" "$KEEP" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const { config } = await import('/app/src/config.js');
const [name, keep] = process.argv.slice(2);
process.umask(0o077);
fs.mkdirSync(config.backupDir, { recursive: true });
const file = path.join(config.backupDir, name);
if (!fs.existsSync(config.dbFile)) throw new Error(`no database at ${config.dbFile}`);
const db = new DatabaseSync(config.dbFile);
db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
db.close();
const copy = new DatabaseSync(file, { readOnly: true });
const check = copy.prepare('PRAGMA integrity_check').get().integrity_check;
const items = copy.prepare('SELECT count(*) AS n FROM items').get().n;
copy.close();
if (check !== 'ok') throw new Error(`snapshot is damaged: ${check}`);
const all = fs.readdirSync(config.backupDir).filter(f => /^before-update-.*\.db$/.test(f)).sort();
for (const f of all.slice(0, -Number(keep))) fs.unlinkSync(path.join(config.backupDir, f));
console.log(`${file} (${items} items)`);
JS
}

restore() {
  in_app "$1" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
const { config } = await import('/app/src/config.js');
process.umask(0o077);
const tmp = `${config.dbFile}.restoring`;
fs.copyFileSync(path.join(config.backupDir, process.argv[2]), tmp);
for (const end of ['-wal', '-shm']) fs.rmSync(config.dbFile + end, { force: true });
fs.renameSync(tmp, config.dbFile);
JS
}

undo() {
  local code=$?
  trap - EXIT
  trap '' INT TERM HUP
  set +e
  [[ $STAGE == start || $STAGE == done ]] && exit "$code"
  ((code)) || code=1
  say "The update failed. Going back to the old version"
  if [[ $STAGE == switched ]]; then
    docker compose logs --no-log-prefix --tail 15 "$SERVICE"
    docker compose stop "$SERVICE"
  fi
  if ! docker tag "$OLD_IMAGE" "$IMAGE"; then
    echo "Could not bring back the old image ($OLD_IMAGE). Snapshot of the database: ${SNAPSHOT:-none needed, it was not touched}" >&2
    exit "$code"
  fi
  if [[ $STAGE == switched ]] && ! restore "$SNAPSHOT"; then
    echo "Could not put the database back. Calendar is stopped; the snapshot is $SNAPSHOT in the backups folder." >&2
    exit "$code"
  fi
  repo reset -q --keep "$OLD_COMMIT"
  if [[ $STAGE == stopped || $STAGE == switched ]]; then
    docker compose up -d --no-build --no-deps --force-recreate "$SERVICE"
    answers || { echo "The old version does not answer either: docker compose logs $SERVICE" >&2; exit "$code"; }
  fi
  docker rmi calendar-update:next >/dev/null 2>&1
  say "The old version is running, with its data as it was"
  exit "$code"
}

main() {
  cd "$REPO/.."      # so that docker compose looks for its file from here upwards
  exec 9>"$REPO/.git/update.lock"
  flock -n 9 || die "another update is running"
  trap undo EXIT
  trap 'exit 130' INT TERM HUP

  [[ -z $(repo status --porcelain --untracked-files=no) ]] || die "files in $REPO were changed by hand; undo that first (git status)"
  local container
  container=$(docker compose ps -q "$SERVICE")
  [[ -n $container ]] || die "the service '$SERVICE' is not running"
  IMAGE=$(docker inspect -f '{{.Config.Image}}' "$container")
  OLD_IMAGE=$(docker inspect -f '{{.Image}}' "$container")
  OLD_COMMIT=$(repo rev-parse HEAD)

  say "Getting the newest code"
  repo fetch -q
  if [[ $(repo rev-parse '@{u}') == "$(cat "$DEPLOYED" 2>/dev/null)" ]]; then
    echo "Already up to date: $(repo log -1 --format='%h %s' '@{u}')"
    return
  fi
  OLDER_IMAGE=$(docker image inspect -f '{{.Id}}' calendar-update:previous 2>/dev/null) || true
  # Named before the build: Docker may delete an image as soon as a build takes its name away.
  docker tag "$OLD_IMAGE" calendar-update:previous || die "the image of the running version is gone (it was rebuilt by hand since), so there would be no way back. Run: docker compose up -d --force-recreate $SERVICE   and then this again"
  STAGE=pulled
  repo merge -q --ff-only '@{u}'
  repo log --format='  %h %s' "$OLD_COMMIT..HEAD"

  say "Building (the old version keeps running)"
  docker compose build "$SERVICE"
  NEW_IMAGE=$(docker image inspect -f '{{.Id}}' "$IMAGE")
  docker tag "$NEW_IMAGE" calendar-update:next       # keeps a name on it while the old version takes the snapshot
  docker tag "$OLD_IMAGE" "$IMAGE"

  say "Stopping Calendar and taking a snapshot of the database"
  STAGE=stopped
  docker compose stop "$SERVICE"
  SNAPSHOT="before-update-$(date -u +%Y-%m-%dT%H%M%SZ).db"
  snapshot "$SNAPSHOT"

  say "Starting the new version"
  docker tag "$NEW_IMAGE" "$IMAGE"
  STAGE=switched
  docker compose up -d --no-build --no-deps --force-recreate "$SERVICE"
  answers || die "the new version did not answer within $WAIT seconds"

  STAGE=done
  repo rev-parse HEAD > "$DEPLOYED"
  docker rmi calendar-update:next >/dev/null || true
  # The version before the previous one is no longer needed.
  if [[ -n $OLDER_IMAGE && $OLDER_IMAGE != "$OLD_IMAGE" && $OLDER_IMAGE != "$NEW_IMAGE" ]]; then
    docker rmi "$OLDER_IMAGE" >/dev/null 2>&1 || true
  fi
  say "Done: running $(repo log -1 --format='%h %s')"
}

main "$@"; exit    # read in full before it runs, so the pull may replace this file
