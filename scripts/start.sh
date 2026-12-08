#!/usr/bin/env bash
# Starts the API, the background worker and the web app. Ctrl+C stops all three.
# Ports can be changed when another project already uses them:  WEB_PORT=3100 API_PORT=4100 ./scripts/start.sh
set -uo pipefail
cd "$(dirname "$0")/.."

WEB_PORT=${WEB_PORT:-3000}
export API_PORT=${API_PORT:-4000}
export BACKEND_URL="http://localhost:$API_PORT"
export APP_URL=${APP_URL:-http://localhost:$WEB_PORT}
# The seeded demo account exists only in local development, so only then does the login page offer it.
export NEXT_PUBLIC_SHOW_DEMO=true

busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
for port in "$WEB_PORT" "$API_PORT"; do
  if busy "$port"; then
    printf "\033[1;31m✗ Port %s is already in use.\033[0m Stop that program, or pick free ports: WEB_PORT=3100 API_PORT=4100 ./scripts/start.sh\n" "$port"
    exit 1
  fi
done

check() { # name, command, hint
  eval "$2" >/dev/null 2>&1 || { printf "\033[1;31m✗ %s isn't reachable.\033[0m %s\n" "$1" "$3"; exit 1; }
}
[ -f backend/.env ] || { echo "Run ./scripts/setup.sh first."; exit 1; }
check "Postgres" "node -e \"const n=require('net').connect(5432,'127.0.0.1');n.on('connect',()=>process.exit(0));n.on('error',()=>process.exit(1))\"" "Start it with 'docker compose up -d' or 'brew services start postgresql@17'."
check "Redis" "node -e \"const n=require('net').connect(6379,'127.0.0.1');n.on('connect',()=>process.exit(0));n.on('error',()=>process.exit(1))\"" "Start it with 'docker compose up -d' or 'brew services start redis'."

npm run db:migrate -w backend >/dev/null || { echo "Database migration failed."; exit 1; }

PIDS=()
run() { # label, color, command...
  local label=$1 color=$2; shift 2
  ( "$@" 2>&1 | while IFS= read -r line; do printf "\033[%sm%-6s\033[0m %s\n" "$color" "$label" "$line"; done ) &
  PIDS+=($!)
}

# Stops a process and everything it started, and nothing else (other projects' servers are left alone).
killtree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do killtree "$child"; done
  kill -TERM "$1" 2>/dev/null
}

cleanup() {
  printf "\nStopping Applora…\n"
  for pid in "${PIDS[@]}"; do killtree "$pid"; done
  wait 2>/dev/null
  echo "Stopped."
  exit 0
}
trap cleanup INT TERM

run api "38;5;208" npm run dev -w backend
run worker "38;5;141" npm run dev:worker -w backend
run web "38;5;39" npm run dev -w frontend -- --port "$WEB_PORT"

printf "\n\033[1mApplora is starting\033[0m\n  App:      http://localhost:$WEB_PORT   (demo: demo@applora.local / Demo12345)\n  API:      http://localhost:$API_PORT/api/health\n  Mailpit:  http://localhost:8025   (every email the app sends)\n  Press Ctrl+C to stop.\n\n"
wait
