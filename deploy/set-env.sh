#!/usr/bin/env bash
# Sets one line of a .env file (KEY=value), keeping every other line (admin login, etc.).
# Usage: set-env.sh FILE KEY VALUE
set -euo pipefail
FILE="$1"; KEY="$2"; VALUE="$3"
touch "$FILE"
TMP="$(mktemp "$FILE.XXXXXX")"
grep -v "^$KEY=" "$FILE" > "$TMP" || true
printf '%s=%s\n' "$KEY" "$VALUE" >> "$TMP"
chmod 600 "$TMP"
mv "$TMP" "$FILE"
