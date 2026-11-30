#!/usr/bin/env bash
# Renews the Let's Encrypt certificate (webroot via nginx) and reloads nginx.
# certbot only renews within 30 days of expiry, so running this daily is cheap.
# Installed by: echo '17 3 * * * root /home/ubuntu/option_dashboard/scripts/renew-cert.sh' | sudo tee /etc/cron.d/renew-cert
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose -f docker-compose.prod.yml run --rm certbot renew --webroot -w /var/www/certbot --quiet
docker compose -f docker-compose.prod.yml exec -T nginx nginx -s reload
