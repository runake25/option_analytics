#!/usr/bin/env bash
# One-time setup for a fresh Ubuntu server (24.04 or later, IPv4, ports 80 and 443 open).
#
#   curl -fsSLO https://raw.githubusercontent.com/runake25/option_analytics/main/scripts/setup-server.sh
#   bash setup-server.sh [git-branch]
#
# Safe to re-run: every step checks whether it has already been done.
# It does NOT touch DNS or certificates; see README "Deploying".
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/runake25/option_analytics.git}"
BRANCH="${1:-main}"
APP_DIR="${APP_DIR:-$HOME/option_analytics}"

log() { printf '\n==> %s\n' "$*"; }

log "Installing Docker from Ubuntu's repositories"
if ! command -v docker >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y docker.io docker-compose-v2 git
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER"
fi

# The stack needs ~350 MB at runtime; on a 1-2 GB machine the image build (Go + Vite)
# needs swap, so a 2 GB swap file is added either way.
log "Ensuring a 2 GB swap file"
if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf >/dev/null
  sudo sysctl -p /etc/sysctl.d/99-swappiness.conf >/dev/null
fi

# Keep Docker's JSON logs from slowly filling the disk.
log "Capping container log size"
if [ ! -f /etc/docker/daemon.json ]; then
  echo '{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}' | sudo tee /etc/docker/daemon.json >/dev/null
  sudo systemctl restart docker
fi

log "Fetching the code ($BRANCH)"
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
else
  git -C "$APP_DIR" fetch origin "$BRANCH" && git -C "$APP_DIR" checkout "$BRANCH" && git -C "$APP_DIR" pull --ff-only
fi

cd "$APP_DIR"
if [ ! -f .env ]; then
  cat <<'MSG'

Next steps (nothing else is started until .env exists):
  1. cp .env.example .env, then set DOMAIN, POSTGRES_PASSWORD and SSL_EMAIL
     (and your domain in nginx/nginx.conf).
  2. Point DNS at this machine and issue certificates: bash scripts/init-ssl.sh
     (or restore an existing certbot-conf volume from another server).
  3. Re-run this script to build and start the stack.
MSG
  exit 0
fi

log "Building and starting the stack"
sudo docker compose -f docker-compose.prod.yml up -d --build

log "Waiting for the backend to report ready"
for _ in $(seq 1 60); do
  if sudo docker compose -f docker-compose.prod.yml exec -T backend wget -qO- http://127.0.0.1:8080/health/ready >/dev/null 2>&1; then
    echo "Backend is ready."
    sudo docker compose -f docker-compose.prod.yml ps
    exit 0
  fi
  sleep 5
done
echo "Backend did not become ready in 5 minutes; check: sudo docker compose -f docker-compose.prod.yml logs backend" >&2
exit 1
