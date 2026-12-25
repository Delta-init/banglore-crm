#!/usr/bin/env bash
#
# Stands up a throwaway mongod and runs scripts/finance-refunds-check.ts against it (2026-12-25). Tears it down after.
#
# Nothing here touches a configured database: the scratch mongod runs on a free port of its own with its own data
# directory under the scratchpad, the check runs under `env -i` (none of this shell's variables), bun is told not to
# read .env and DOTENV_CONFIG_PATH points nowhere, and the check refuses to start unless MONGODB_URI names the scratch
# database.
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="${FINANCE_REFUNDS_SCRATCH:-/private/tmp/claude-501/s/137404382429/scratchpad}"
mkdir -p "$SCRATCH"
WORK="$(mktemp -d "$SCRATCH/finance-refunds-check.XXXXXX")"
BUN="$(command -v bun)"
MONGOD="$(command -v mongod)"

# A free port: the first one from 27400 that nothing listens on.
PORT="${FINANCE_REFUNDS_MONGO_PORT:-}"
if [ -z "$PORT" ]; then
  for p in $(seq 27400 27499); do
    if ! lsof -ti:"$p" >/dev/null 2>&1; then PORT="$p"; break; fi
  done
fi
if [ -z "$PORT" ] || lsof -ti:"$PORT" >/dev/null 2>&1; then
  echo "No free port for the scratch mongod. Set FINANCE_REFUNDS_MONGO_PORT." >&2
  rm -rf "$WORK"
  exit 1
fi

cleanup() {
  local code=$?
  # Some mongod builds have no --shutdown; stop it by its port instead.
  local pid
  pid="$(lsof -ti:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pid" ]; then
    kill $pid 2>/dev/null || true
    for _ in $(seq 1 50); do kill -0 $pid 2>/dev/null || break; sleep 0.2; done
  fi
  rm -rf "$WORK"
  exit $code
}
# Only now: a port somebody else holds must make this stop, not get killed by the cleanup.
trap cleanup EXIT INT TERM

mkdir -p "$WORK/db" "$WORK/log" "$WORK/tmp"
"$MONGOD" --dbpath "$WORK/db" --port "$PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

cd "$REPO"
env -i \
  PATH="$(dirname "$BUN"):/usr/bin:/bin" HOME="$WORK" TMPDIR="$WORK/tmp" \
  MONGODB_URI="mongodb://127.0.0.1:$PORT/crm-finance-refunds-scratch" DOTENV_CONFIG_PATH=/nonexistent \
  "$BUN" --no-env-file run scripts/finance-refunds-check.ts
