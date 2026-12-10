#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server for the TAO 3D Viewer. Run by deploy.sh --setup
# (as root, with DOMAIN, LETSENCRYPT_EMAIL, GIT_REPO, GIT_BRANCH set). Safe to run again.
#
# Result:
#   /opt/tao3d/app      the git repository (this folder's parent), built
#   /opt/tao3d/data     map data (uploaded by deploy.sh --data)
#   /opt/tao3d/gtfs     TAO timetable (downloaded here, refreshed weekly)
#   /opt/tao3d/scripts  data scripts (uploaded by deploy.sh --data)
#   /opt/tao3d/logs     app logs, one file per day
#   /opt/tao3d/stats    visit statistics (daily totals, SQLite)
#   /opt/tao3d/geoip    DB-IP location database (refreshed monthly)
#   service tao3d (Node.js on 127.0.0.1:3000) behind nginx with a Let's Encrypt certificate
set -euo pipefail

: "${DOMAIN:?DOMAIN is not set}"
: "${LETSENCRYPT_EMAIL:?LETSENCRYPT_EMAIL is not set}"
: "${GIT_REPO:?GIT_REPO is not set}"
: "${PUBLIC_IP:?PUBLIC_IP is not set}"
: "${MAPBOX_TOKEN:?MAPBOX_TOKEN is not set}"
GIT_BRANCH="${GIT_BRANCH:-main}"
BASE=/opt/tao3d
step() { echo; echo "==> $*"; }

step "System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ca-certificates curl git nginx certbot python3 unzip rsync ufw

step "Node.js 22 (NodeSource)"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -yq nodejs
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<12)) { console.error("Node.js 22.12 or later needed, found "+process.versions.node); process.exit(1); }'
echo "node $(node -v), npm $(npm -v)"

step "User and folders"
id tao >/dev/null 2>&1 || useradd --system --home-dir "$BASE" --shell /usr/sbin/nologin tao
mkdir -p "$BASE"/{data,gtfs,logs,scripts,stats,geoip}
chown tao:tao "$BASE" "$BASE"/{data,gtfs,logs,scripts,stats,geoip}
chmod 750 "$BASE/stats"

step "App code ($GIT_REPO, $GIT_BRANCH)"
if [[ ! -d "$BASE/app/.git" ]]; then
  sudo -u tao git clone --branch "$GIT_BRANCH" "$GIT_REPO" "$BASE/app"
else
  sudo -u tao git -C "$BASE/app" fetch origin "$GIT_BRANCH"
  sudo -u tao git -C "$BASE/app" reset --hard "origin/$GIT_BRANCH"
fi
chmod +x "$BASE/app/deploy/"*.sh

step "Map data"
for f in routes.geojson stops.geojson landmarks.geojson orleans-metropole.geojson; do
  [[ -f "$BASE/data/$f" ]] || echo "WARNING: $BASE/data/$f missing: run deploy.sh --data from your Mac"
done
[[ -d "$BASE/data/buildings" ]] || echo "WARNING: $BASE/data/buildings missing (3D buildings): run deploy.sh --data"

step "Timetable (GTFS)"
NO_RESTART=1 "$BASE/app/deploy/update-gtfs.sh" --force

step "Location database (DB-IP Lite, for visit statistics)"
NO_RESTART=1 "$BASE/app/deploy/update-geoip.sh" || echo "WARNING: location database not downloaded (visits are still counted, without region)"

step "Build"
# Mapbox token for the web build (src/.env is not in git). Other lines of .env (admin login) are kept.
sudo -u tao bash "$BASE/app/deploy/set-env.sh" "$BASE/app/.env" VITE_MAPBOX_TOKEN "$MAPBOX_TOKEN"
sudo -u tao bash -c "cd '$BASE/app' && npm ci --no-audit --no-fund && npm run build"

step "Service"
cp "$BASE/app/deploy/tao3d.service" /etc/systemd/system/tao3d.service
cp "$BASE/app/deploy/tao3d-gtfs.service" /etc/systemd/system/tao3d-gtfs.service
cp "$BASE/app/deploy/tao3d-gtfs.timer" /etc/systemd/system/tao3d-gtfs.timer
cp "$BASE/app/deploy/tao3d-geoip.service" /etc/systemd/system/tao3d-geoip.service
cp "$BASE/app/deploy/tao3d-geoip.timer" /etc/systemd/system/tao3d-geoip.timer
systemctl daemon-reload
systemctl enable --now tao3d
systemctl enable --now tao3d-gtfs.timer
systemctl enable --now tao3d-geoip.timer
systemctl restart tao3d

step "Ports 80 and 443 on $PUBLIC_IP"
# nginx binds $PUBLIC_IP only, so a program listening on all addresses (0.0.0.0 or [::]) on 80 or 443
# blocks it. Addresses of Tailscale (100.x) and localhost are fine.
# nginx's own default site listens on all addresses: remove it first.
rm -f /etc/nginx/sites-enabled/default
if systemctl is-active -q nginx; then systemctl restart nginx; fi
busy="$(ss -Htlnp '( sport = :80 or sport = :443 )' | grep -E ' (0\.0\.0\.0|\*|\[::\]):(80|443) ' | grep -v '"nginx"' || true)"
if [[ -n "$busy" ]]; then
  echo "$busy"
  echo "Another program listens on port 80 or 443 on all addresses (above). Move it first: see docs/DEPLOYMENT.md."
  exit 1
fi

step "nginx connection limits"
# Each open map holds a live connection (two inside nginx). Ubuntu's default allows ~700 viewers.
sed -i -E 's/^(\s*)worker_connections\s+[0-9]+;/\1worker_connections 8192;/' /etc/nginx/nginx.conf
grep -q '^worker_rlimit_nofile' /etc/nginx/nginx.conf || sed -i '/^worker_processes/a worker_rlimit_nofile 32768;' /etc/nginx/nginx.conf
grep -E 'worker_(connections|rlimit_nofile)' /etc/nginx/nginx.conf

step "nginx (http only, for the certificate check)"
mkdir -p /var/www/letsencrypt
rm -f /etc/nginx/sites-enabled/default
if [[ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]]; then
  cat > /etc/nginx/sites-available/tao3d <<CONF
server {
    listen $PUBLIC_IP:80;
    server_name $DOMAIN;
    location /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
    location / { return 404; }
}
CONF
  ln -sf /etc/nginx/sites-available/tao3d /etc/nginx/sites-enabled/tao3d
  nginx -t
  systemctl restart nginx
fi

step "Firewall: open HTTP and HTTPS (existing rules, including SSH, are left as they are)"
if ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full'
else
  echo "ufw is not active: nothing changed"
fi

step "HTTPS certificate (Let's Encrypt) for $DOMAIN"
# Renewed automatically by certbot's timer; nginx reloads after each renewal.
certbot certonly --webroot -w /var/www/letsencrypt -d "$DOMAIN" --non-interactive --agree-tos \
  -m "$LETSENCRYPT_EMAIL" --keep-until-expiring --deploy-hook "systemctl reload nginx"

step "nginx (full site)"
sed -e "s/DOMAIN/$DOMAIN/g" -e "s/PUBLIC_IP/$PUBLIC_IP/g" "$BASE/app/deploy/nginx-tao3d.conf" > /etc/nginx/sites-available/tao3d
ln -sf /etc/nginx/sites-available/tao3d /etc/nginx/sites-enabled/tao3d
nginx -t
systemctl reload nginx

step "Log retention (90 days) and removal of older full-IP logs"
cp "$BASE/app/deploy/logrotate-tao3d" /etc/logrotate.d/tao3d
logrotate --debug /etc/logrotate.d/tao3d >/dev/null 2>&1 || echo "WARNING: logrotate check failed"
# Before the privacy change, nginx wrote full IP addresses to its default logs: rotate them away.
find /var/log/nginx -maxdepth 1 -name 'access.log*' -mtime +90 -delete

if ! grep -q '^ADMIN_PASSWORD_HASH=' "$BASE/app/.env"; then
  echo
  echo "Admin dashboard (/admin) is off until you set a login. On the server:"
  echo "  cd $BASE/app && sudo -u tao npm run admin-password && sudo systemctl restart tao3d"
fi

step "Check"
for _ in $(seq 1 30); do
  if curl -fsS "https://$DOMAIN/api/health" >/dev/null; then
    echo "OK: https://$DOMAIN is up"
    exit 0
  fi
  sleep 2
done
echo "The app did not answer on https://$DOMAIN/api/health: see journalctl -u tao3d -n 50"
exit 1
