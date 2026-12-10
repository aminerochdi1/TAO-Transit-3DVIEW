#!/usr/bin/env bash
# Downloads the free DB-IP "IP to City Lite" database (CC BY 4.0, https://db-ip.com), used to count
# visits per country and region (the address itself is not kept). Run monthly by the tao3d-geoip
# timer, or by hand: sudo /opt/tao3d/app/deploy/update-geoip.sh
# DB-IP publishes one file per month; early in a month the new one may not be out yet, so the
# previous month is tried too. If the download fails, the current file stays.
set -euo pipefail

BASE=/opt/tao3d
DEST="$BASE/geoip/dbip-city-lite.mmdb"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$BASE/geoip"

ok=0
for month in "$(date -u +%Y-%m)" "$(date -u -d "$(date -u +%Y-%m-01) -1 month" +%Y-%m)"; do
  url="https://download.db-ip.com/free/dbip-city-lite-$month.mmdb.gz"
  echo "Downloading $url"
  if curl -fsSL --retry 3 -o "$WORK/db.mmdb.gz" "$url"; then ok=1; break; fi
done
[[ $ok == 1 ]] || { echo "Download failed: keeping the current file"; exit 1; }

gunzip -c "$WORK/db.mmdb.gz" > "$WORK/db.mmdb"
# A MaxMind-format file ends with its metadata marker.
tail -c 200000 "$WORK/db.mmdb" | grep -aq 'MaxMind.com' || { echo "Not a valid database: keeping the current file"; exit 1; }

if [[ -f "$DEST" ]] && cmp -s "$WORK/db.mmdb" "$DEST"; then
  echo "Location database unchanged."
  exit 0
fi
install -o tao -g tao -m 644 "$WORK/db.mmdb" "$DEST"
echo "Location database updated ($(du -h "$DEST" | cut -f1))."

if [[ "${NO_RESTART:-}" != "1" ]]; then
  systemctl restart tao3d
  echo "App restarted with the new location database."
fi
