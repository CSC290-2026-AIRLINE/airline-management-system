#!/bin/sh
# Runs on the VM from cron: takes the Compose file from main, pulls new images, migrates, restarts what changed.
# Silent unless something fails or a container is replaced.
set -eu

APP_DIR="${APP_DIR:-$HOME/airline-management-system}"
COMPOSE_URL="https://raw.githubusercontent.com/CSC290-2026-AIRLINE/airline-management-system/main/docker-compose.prod.yml"

cd "$APP_DIR"

run() {
  out=$("$@" 2>&1) || { echo "$(date -Is) failed: $*"; echo "$out"; exit 1; }
}

# Check the new file against this VM's .env before replacing the one in use.
run curl -fsSL "$COMPOSE_URL" -o docker-compose.yml.new
run docker compose -f docker-compose.yml.new config -q
if ! cmp -s docker-compose.yml.new docker-compose.yml; then
  cp docker-compose.yml docker-compose.yml.bak
  mv docker-compose.yml.new docker-compose.yml
  echo "$(date -Is) Compose file updated (previous one is docker-compose.yml.bak)"
else
  rm docker-compose.yml.new
fi

run docker compose pull -q backend customer-web staff-web
run docker compose run --rm -T backend npx --no-install prisma migrate deploy

before=$(docker compose ps -q)
run docker compose up -d
[ "$before" = "$(docker compose ps -q)" ] || echo "$(date -Is) deployed"
