#!/usr/bin/env bash
# Downloads the latest TAO timetable (GTFS) on the server, rebuilds the route lines and stops from it,
# and restarts the app. Run weekly by the tao3d-gtfs timer, or by hand: sudo /opt/tao3d/app/deploy/update-gtfs.sh
# Does nothing if the published timetable has not changed. If anything fails, the current timetable stays.
set -euo pipefail

GTFS_URL="${GTFS_URL:-https://chouette.enroute.mobi/api/v1/datas/keolis_orleans/gtfs.zip}"
BASE=/opt/tao3d
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "Downloading $GTFS_URL"
curl -fsSL --retry 3 -o "$WORK/gtfs.zip" "$GTFS_URL"
unzip -tq "$WORK/gtfs.zip" >/dev/null
for f in routes.txt trips.txt stops.txt stop_times.txt shapes.txt calendar_dates.txt; do
  unzip -l "$WORK/gtfs.zip" "$f" >/dev/null || { echo "gtfs.zip has no $f: keeping the current timetable"; exit 1; }
done

NEW_SUM="$(sha256sum "$WORK/gtfs.zip" | cut -d' ' -f1)"
if [[ -f "$BASE/gtfs/.sha256" && "$(cat "$BASE/gtfs/.sha256")" == "$NEW_SUM" && "${1:-}" != "--force" ]]; then
  echo "Timetable unchanged."
  exit 0
fi

mkdir -p "$WORK/gtfs"
unzip -q "$WORK/gtfs.zip" -d "$WORK/gtfs"
echo "$NEW_SUM" > "$WORK/gtfs/.sha256"

# Swap in the new timetable, keeping the previous one until the rebuild has worked.
rm -rf "$BASE/gtfs.old"
[[ -d "$BASE/gtfs" ]] && mv "$BASE/gtfs" "$BASE/gtfs.old"
mv "$WORK/gtfs" "$BASE/gtfs"
chown -R tao:tao "$BASE/gtfs"

if [[ -f "$BASE/scripts/build_network.py" ]]; then
  echo "Rebuilding route lines and stops"
  if ! sudo -u tao python3 "$BASE/scripts/build_network.py"; then
    echo "Rebuild failed: putting the previous timetable back"
    rm -rf "$BASE/gtfs"
    [[ -d "$BASE/gtfs.old" ]] && mv "$BASE/gtfs.old" "$BASE/gtfs"
    exit 1
  fi
else
  echo "scripts/build_network.py missing (upload it with: deploy.sh --data); route lines not rebuilt"
fi

if [[ "${NO_RESTART:-}" != "1" ]]; then
  systemctl restart tao3d
  echo "App restarted with the new timetable."
fi
