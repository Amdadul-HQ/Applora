#!/usr/bin/env bash
# Asks for API keys without showing them and saves them in backend/.env.
# Usage: ./scripts/set-keys.sh                       (Anthropic and SerpApi)
#        ./scripts/set-keys.sh ADZUNA_APP_ID ADZUNA_APP_KEY   (any variables)
set -euo pipefail
cd "$(dirname "$0")/../backend"
[ -f .env ] || { echo "backend/.env is missing. Run ./scripts/setup.sh first."; exit 1; }
[ $# -gt 0 ] || set -- ANTHROPIC_API_KEY SERPAPI_KEY

for name in "$@"; do
  printf "%s (input hidden, press Enter to skip): " "$name"
  IFS= read -rs value
  echo
  value="$(printf "%s" "$value" | tr -d '[:space:]')"
  if [ -z "$value" ]; then echo "  skipped"; continue; fi
  # Node rewrites the line so characters in the key can't break the file.
  KEY_NAME="$name" KEY_VALUE="$value" node -e '
    const fs = require("fs");
    const name = process.env.KEY_NAME, value = process.env.KEY_VALUE;
    let text = fs.readFileSync(".env", "utf8");
    const re = new RegExp("^" + name + "=.*$", "m");
    text = re.test(text) ? text.replace(re, () => `${name}=${value}`) : text.trimEnd() + `\n${name}=${value}\n`;
    fs.writeFileSync(".env", text);
  '
  echo "  saved (${#value} characters)"
done
unset value
echo "Done. Restart Applora so it picks up the new keys."
