#!/usr/bin/env bash
# One-time setup: services, packages, database tables and demo data.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
say() { printf "\n\033[1;38;5;202m▸ %s\033[0m\n" "$*"; }
fail() { printf "\n\033[1;31m✗ %s\033[0m\n" "$*"; exit 1; }

command -v node >/dev/null || fail "Node.js 20 or newer is required: https://nodejs.org"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || fail "Node.js 20 or newer is required (you have $(node -v))."

wait_for() { # name, command
  for _ in $(seq 1 40); do eval "$2" >/dev/null 2>&1 && return 0; sleep 1; done
  fail "$1 did not start."
}

if docker info >/dev/null 2>&1; then
  say "Starting Postgres, Redis and Mailpit with Docker"
  docker compose up -d
  wait_for "Postgres" "docker compose exec -T postgres pg_isready -U applora"
elif command -v brew >/dev/null; then
  say "Docker isn't running, so installing Postgres, Redis and Mailpit with Homebrew"
  HOMEBREW_NO_AUTO_UPDATE=1 brew install postgresql@17 redis mailpit
  brew services start postgresql@17 && brew services start redis && brew services start mailpit
  PG="$(brew --prefix postgresql@17)/bin"
  wait_for "Postgres" "$PG/pg_isready"
  "$PG/psql" postgres -tc "select 1 from pg_roles where rolname='applora'" | grep -q 1 \
    || "$PG/psql" postgres -c "create role applora login password 'applora' createdb;"
  "$PG/psql" postgres -tc "select 1 from pg_database where datname='applora'" | grep -q 1 \
    || "$PG/createdb" -O applora applora
  "$PG/psql" postgres -tc "select 1 from pg_database where datname='applora_test'" | grep -q 1 \
    || "$PG/createdb" -O applora applora_test
else
  fail "Start Docker Desktop, or install Homebrew (https://brew.sh), then run this again."
fi
wait_for "Redis" "redis-cli ping || docker compose exec -T redis redis-cli ping"

if [ ! -f backend/.env ]; then
  say "Creating backend/.env with a fresh encryption key"
  KEY=$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64"))')
  sed "s|^ENCRYPTION_KEY=$|ENCRYPTION_KEY=$KEY|" backend/.env.example > backend/.env
fi
[ -f frontend/.env.local ] || cp frontend/.env.example frontend/.env.local

say "Installing packages"
npm install

say "Creating database tables"
npm run db:migrate -w backend

say "Loading demo data"
npm run db:seed -w backend

say "Setup complete. Start Applora with: ./scripts/start.sh"
