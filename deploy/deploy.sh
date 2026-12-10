#!/usr/bin/env bash
# One-command deploy of the TAO 3D Viewer, run from your Mac in the src/ folder:
#
#   ./deploy/deploy.sh            update the app: the server pulls the pushed code, builds, restarts
#   ./deploy/deploy.sh --data     also upload map data (../data) and data scripts (../scripts)
#   ./deploy/deploy.sh --setup    first time: set up the server (Node.js, nginx, HTTPS, service), with --data
#
# Settings: deploy/deploy.env (copy deploy/deploy.env.example). The server deploys what is pushed to
# GitHub, so commit and push first; the script stops if your branch has unpushed or uncommitted changes.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$(cd "$HERE/.." && pwd)"       # src/ (the git repository)
PROJECT="$(cd "$APP/.." && pwd)"    # project folder with data/ and scripts/
ENV_FILE="$HERE/deploy.env"
[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE: copy deploy.env.example and fill it in."; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
: "${DEPLOY_HOST:?}" "${DOMAIN:?}" "${PUBLIC_IP:?}" "${GIT_REPO:?}" "${MAPBOX_TOKEN:?}"
GIT_BRANCH="${GIT_BRANCH:-main}"

SETUP=0; DATA=0
for arg in "$@"; do
  case "$arg" in
    --setup) SETUP=1; DATA=1 ;;
    --data) DATA=1 ;;
    *) echo "Unknown option $arg"; exit 1 ;;
  esac
done

step() { echo; echo "==> $*"; }
# -t so sudo can ask for your password on the server.
remote() { ssh -t -o ServerAliveInterval=30 "$DEPLOY_HOST" "$@"; }

step "Checking that the code on GitHub is what you have here"
cd "$APP"
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Uncommitted changes in $APP: commit (and push) them first."; git status --short; exit 1
fi
git fetch -q origin "$GIT_BRANCH"
if [[ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$GIT_BRANCH")" ]]; then
  echo "Your $GIT_BRANCH is not the same as origin/$GIT_BRANCH: push (or pull) first."; exit 1
fi
echo "Deploying $(git log -1 --format='%h %s')"

if [[ $DATA == 1 ]]; then
  step "Uploading map data and data scripts"
  # Upload to a folder in your home on the server (no sudo needed), then copy into /opt/tao3d with sudo.
  remote "command -v rsync >/dev/null || sudo apt-get install -yq rsync; mkdir -p ~/tao3d-upload"
  rsync -az --delete --exclude '.DS_Store' "$PROJECT/data/" "$DEPLOY_HOST:tao3d-upload/data/"
  rsync -az --delete --exclude '.DS_Store' --exclude '__pycache__' "$PROJECT/scripts/" "$DEPLOY_HOST:tao3d-upload/scripts/"
  remote "sudo mkdir -p /opt/tao3d && sudo rsync -a --delete ~/tao3d-upload/data/ /opt/tao3d/data/ && sudo rsync -a --delete ~/tao3d-upload/scripts/ /opt/tao3d/scripts/ && { id tao >/dev/null 2>&1 && sudo chown -R tao:tao /opt/tao3d/data /opt/tao3d/scripts || true; }"
fi

if [[ $SETUP == 1 ]]; then
  step "Setting up the server (first time)"
  remote "mkdir -p ~/tao3d-upload"
  scp -q "$HERE/server-setup.sh" "$DEPLOY_HOST:tao3d-upload/"
  remote "sudo DOMAIN='$DOMAIN' PUBLIC_IP='$PUBLIC_IP' MAPBOX_TOKEN='$MAPBOX_TOKEN' LETSENCRYPT_EMAIL='${LETSENCRYPT_EMAIL:-}' GIT_REPO='$GIT_REPO' GIT_BRANCH='$GIT_BRANCH' bash ~/tao3d-upload/server-setup.sh"
  remote "sudo chown -R tao:tao /opt/tao3d/data /opt/tao3d/scripts"
  exit 0
fi

step "Updating the app on the server"
remote "sudo -u tao bash -c 'set -e; cd /opt/tao3d/app; git fetch -q origin $GIT_BRANCH; git reset -q --hard origin/$GIT_BRANCH; bash deploy/set-env.sh .env VITE_MAPBOX_TOKEN '$MAPBOX_TOKEN'; npm ci --no-audit --no-fund --loglevel=error; npm run build' && sudo systemctl restart tao3d"

step "Checking https://$DOMAIN"
for _ in $(seq 1 30); do
  if curl -fsS "https://$DOMAIN/api/health" >/dev/null; then
    echo "OK: https://$DOMAIN is up ($(git log -1 --format='%h %s'))"
    exit 0
  fi
  sleep 2
done
echo "The app did not answer. On the server: journalctl -u tao3d -n 50"
exit 1
