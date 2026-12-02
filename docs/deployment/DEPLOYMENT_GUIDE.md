# Deployment Guide — Linux VPS + Docker Compose + Nginx + HTTPS

## Prerequisites
- Ubuntu 22.04+ / Debian 12+ Linux VPS
- Docker Engine & Docker Compose plugin (`docker compose`)
- Domain DNS A record pointing to the VPS IP
- TLS certificates (Let's Encrypt / Certbot)

## Setup Steps

1. Clone the repository and configure environment:
   ```bash
   cp .env.example .env
   ```
2. Set production secrets in `.env`:
   - `NODE_ENV=production`
   - Strong 64-char random values for `JWT_ACCESS_SECRET` and `QR_SIGNING_SECRET`
   - `COOKIE_SECURE=true`
   - Real `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `STAFF_EMAIL`, `STAFF_PASSWORD`
   - Set `FRONTEND_URL` & `CORS_ORIGINS` to your live HTTPS domain (`https://your-domain.in`)
   - Production PhonePe (`PAYMENT_PROVIDER_MODE=phonepe_prod`) and storage (`STORAGE_PROVIDER_MODE=mongodb` or `s3`) credentials. WhatsApp sharing runs manually via Admin **WhatsApp Tickets** (`wa.me` links, no external WhatsApp/SMTP API credentials required).
3. Place SSL certificates in `infrastructure/nginx/certs/fullchain.pem` and `privkey.pem` and enable the port 443 server block in `infrastructure/nginx/default.conf`.
4. Launch the stack:
   ```bash
   bash infrastructure/scripts/deploy.sh
   ```

## Backups & Restore
- Create compressed MongoDB backup:
  ```bash
  bash infrastructure/scripts/backup-mongo.sh ./backups
  ```
- Restore from backup:
  ```bash
  bash infrastructure/scripts/restore-mongo.sh ./backups/eventflow_YYYYMMDD_HHMMSS.archive.gz
  ```
