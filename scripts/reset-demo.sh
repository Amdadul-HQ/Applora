#!/usr/bin/env bash
# Puts the demo account back to its starting state.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run db:reset-demo -w backend
