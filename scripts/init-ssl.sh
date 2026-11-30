#!/bin/bash
# SSL Certificate Initialization Script
# Run this once to set up SSL certificates for $DOMAIN (default optiondashboard.site)

set -e

DOMAIN="${DOMAIN:-optiondashboard.site}"
EMAIL="${SSL_EMAIL:-admin@optiondashboard.site}"

echo "🔐 SSL Certificate Setup for $DOMAIN"
echo "======================================"
echo ""

# Check if domain resolves to this server
echo "📡 Checking DNS resolution..."
DOMAIN_IP=$(dig +short $DOMAIN | tail -n1)
SERVER_IP=$(curl -4 -s ifconfig.me)

if [ "$DOMAIN_IP" != "$SERVER_IP" ]; then
    echo "⚠️  WARNING: Domain $DOMAIN resolves to $DOMAIN_IP"
    echo "   But this server's IP is $SERVER_IP"
    echo "   Please point your DNS records at this server first!"
    echo ""
    read -p "Continue anyway? (y/N) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
fi

echo "✅ DNS check passed"
echo ""

# Create nginx directory structure
echo "📁 Creating directory structure..."
mkdir -p nginx/ssl
mkdir -p certbot-data
mkdir -p certbot-conf

# Create temporary nginx config for HTTP-only (for certificate challenge)
echo "📝 Creating temporary HTTP-only nginx config..."
cat > nginx/nginx.conf.temp << 'EOF'
user nginx;
worker_processes auto;
error_log /var/log/nginx/error.log warn;
pid /var/run/nginx.pid;

events {
    worker_connections 1024;
}

http {
    include /etc/nginx/mime.types;
    default_type application/octet-stream;

    server {
        listen 80;
        server_name _;

        location /.well-known/acme-challenge/ {
            root /var/www/certbot;
        }

        location / {
            return 200 "Server is running. SSL setup in progress...\n";
            add_header Content-Type text/plain;
        }
    }
}
EOF

# Backup original nginx config
if [ -f nginx/nginx.conf ]; then
    cp nginx/nginx.conf nginx/nginx.conf.backup
fi

cp nginx/nginx.conf.temp nginx/nginx.conf

echo "✅ Temporary config created"
echo ""

# Start nginx for certificate challenge
echo "🚀 Starting nginx for certificate challenge..."
docker compose -f docker-compose.prod.yml up -d nginx

sleep 5

# Obtain certificate
echo "🔐 Obtaining SSL certificate from Let's Encrypt..."
echo "   Email: $EMAIL"
echo "   Domain: $DOMAIN"
echo ""

# Tested in the if (not via $?) so set -e can't exit with the temporary config left in place
if docker compose -f docker-compose.prod.yml run --rm certbot \
  certonly --webroot --webroot-path=/var/www/certbot \
  --email "$EMAIL" \
  --agree-tos --no-eff-email \
  -d "$DOMAIN" -d "www.$DOMAIN"; then
    echo ""
    echo "✅ SSL certificate obtained successfully!"
    echo ""
    
    # Restore original nginx config with SSL
    if [ -f nginx/nginx.conf.backup ]; then
        mv nginx/nginx.conf.backup nginx/nginx.conf
    fi
    
    # Restart nginx with SSL config
    echo "🔄 Restarting nginx with SSL configuration..."
    docker compose -f docker-compose.prod.yml restart nginx
    
    echo ""
    echo "✅ SSL setup complete!"
    echo "🌐 Your site is now available at: https://$DOMAIN"
    echo ""
    echo "📋 Next steps:"
    echo "   1. Start all services: docker compose -f docker-compose.prod.yml up -d"
    echo "   2. Check logs: docker compose -f docker-compose.prod.yml logs -f"
    echo "   3. Visit: https://$DOMAIN"
    echo ""
else
    echo ""
    echo "❌ Failed to obtain SSL certificate"
    echo ""
    echo "Common issues:"
    echo "   1. DNS not propagated yet (wait 10-30 minutes)"
    echo "   2. Port 80 not accessible (check EC2 security group)"
    echo "   3. Domain doesn't point to this server"
    echo ""
    if [ -f nginx/nginx.conf.backup ]; then
        mv nginx/nginx.conf.backup nginx/nginx.conf
    fi
    echo "To retry: ./scripts/init-ssl.sh"
    exit 1
fi
