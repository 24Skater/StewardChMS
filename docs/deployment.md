# StewardChMS — Deployment and Production Operations Guide

## Table of Contents

1. [Local Development Setup](#local-development-setup)
2. [Docker Compose Deployment](#docker-compose-deployment)
3. [Production Checklist](#production-checklist)
4. [Email](#email)
5. [Stripe Integration](#stripe-integration)
6. [Environment Variables Reference](#environment-variables-reference)
7. [Health Check](#health-check)
8. [Database Maintenance](#database-maintenance)
9. [Security Hardening](#security-hardening)
10. [CI/CD Integration](#cicd-integration)

---

## Local Development Setup

### Prerequisites

| Requirement | Minimum Version | Notes |
|-------------|----------------|-------|
| Node.js | 20.x | Node 24 recommended (the Docker images use 24.24.0); 20 is the minimum the engine field allows |
| npm | 10.x | Bundled with Node 24 (10 or later works) |
| PostgreSQL | 16.x | Must be running and reachable before starting the backend |

### Step-by-Step Setup

**1. Clone the repository**

```bash
git clone https://github.com/your-org/StewardChMS.git
cd StewardChMS
```

**2. Install all workspace dependencies**

```bash
npm ci
```

This installs dependencies for all three workspaces (`frontend`, `backend`, `shared`) in a single step.

**3. Create the backend environment file**

```bash
cd backend
cp env.example .env
```

Open `backend/.env` and set at minimum:

```dotenv
DATABASE_URL="postgresql://your_user:your_password@localhost:5432/stewardchms"
JWT_SECRET=your-super-secret-jwt-key-change-in-production
CORS_ORIGIN=http://localhost:5173
```

See [Environment Variables Reference](#environment-variables-reference) for all supported variables.

**4. Create the database**

```bash
# Using psql
psql -U postgres -c "CREATE DATABASE stewardchms;"

# Or via createdb
createdb -U postgres stewardchms
```

**5. Run database migrations**

```bash
npm run db:migrate -w backend
```

Prisma creates all tables and generates the client. If prompted for a migration name, enter a short label such as `init`.

**6. Seed the database**

```bash
npm run db:seed -w backend
```

The seed script is fully idempotent. On first run it creates:

- All 37 system permissions across all domains
- The `admin` role with all permissions assigned
- The `scheduler` role with `schedules.view` and `schedules.manage`
- A disabled emergency seed account (`seed@stewardchms.local`) with a randomly generated password
- Two scheduling message templates (`schedule.assigned`, `schedule.reminder`)

The seed script does **not** create the primary admin user. That is done through the in-app setup wizard.

**7. Start both servers**

```bash
# Terminal 1 — backend API on http://localhost:3001
npm run dev:backend

# Terminal 2 — frontend dev server on http://localhost:5173
npm run dev:frontend
```

**8. Complete the setup wizard**

Open `http://localhost:5173`. The app redirects to the setup wizard when no primary admin exists. Complete four steps:

- **Step 1**: Primary admin account (email, password min 12 chars, display name)
- **Step 2**: Church details (name, address, timezone, currency)
- **Step 3**: Branding (logo URL, primary color, tagline)
- **Step 4**: Email provider — choose `none` for local development; configure SMTP or SendGrid for production

### Default Credentials Warning

The `docker.env` file and `docker-compose.yml` ship with these insecure defaults:

- `ADMIN_PASSWORD=admin123`
- `JWT_SECRET=change-this-in-production-please`
- `POSTGRES_PASSWORD=steward123`

**All three must be changed before any deployment accessible from a network.** The backend exits at startup in `NODE_ENV=production` if `JWT_SECRET` is shorter than 32 characters or matches a known insecure default.

---

## Docker Compose Deployment

### Overview

The `docker-compose.yml` at the project root orchestrates four containers:

| Service | Image | Purpose | Exposed Port |
|---------|-------|---------|--------------|
| `db` | `postgres:16-alpine` | PostgreSQL database | 5432 |
| `backend` | Built from `backend/Dockerfile` | Express API (tsx runtime) | 3001 |
| `frontend` | Built from `frontend/Dockerfile` | nginx serving the React SPA | 80 |
| `migrate` | Built from `backend/Dockerfile.migrate` | One-time migration + seed job | none |

All four share the `stewardchms-network` Docker network. The `migrate` service executes `npx prisma migrate deploy && npm run db:seed` then exits (`restart: "no"`).

**Published images.** Pushing a version tag (`git tag -a v0.1.0 -m "StewardChMS 0.1.0"` then `git push origin v0.1.0`) publishes `ghcr.io/24skater/stewardchms-backend`, `-frontend` and `-migrate` at that version. Pull one with `docker pull ghcr.io/24skater/stewardchms-backend:0.1.0`. The tag must point at a commit on `main` and match the versions in `package.json`.

### Environment Variable Customization

```bash
cp docker.env.example docker.env
```

Edit `docker.env` before starting the stack:

```dotenv
# Database
POSTGRES_USER=steward
POSTGRES_PASSWORD=<strong-random-password>
POSTGRES_DB=stewardchms

# JWT -- generate with: openssl rand -hex 32
JWT_SECRET=<64-char-hex-string>
JWT_EXPIRES_IN=7d

# CORS -- set to your actual frontend URL in production
CORS_ORIGIN=https://chms.your-church.com

# Admin user created during first seed
ADMIN_EMAIL=admin@your-church.com
ADMIN_PASSWORD=<strong-password-min-12-chars>
ADMIN_NAME=System Administrator
```

### Starting the Stack

**First run — builds images, runs migrations, and seeds the database:**

```bash
docker compose --env-file docker.env up -d --build
```

Startup order: `migrate` waits for `db` to be healthy, `backend` waits for `migrate` to finish successfully, and `frontend` waits for `backend` to be healthy. If `migrate` fails, `backend` does not start; `docker compose logs migrate` says why.

**Subsequent starts (no code changes):**

```bash
docker compose --env-file docker.env up -d
```

**Rebuild images after code changes:**

```bash
docker compose --env-file docker.env up -d --build
```

### Upgrading

#### Upgrade commands

Migrate first, while the old version is still running, and start the new one only when that has succeeded.

With the bundled database:

```bash
docker compose --env-file docker.env build
docker compose --env-file docker.env run --rm migrate
docker compose --env-file docker.env up -d
```

With your own database container (`docker-compose.existing-db.yml`, which never migrates by itself):

```bash
docker compose -f docker-compose.existing-db.yml --profile migrate run --rm --build migrate
docker compose -f docker-compose.existing-db.yml up -d --build
```

Stop if `migrate` fails: the old version is still running. Use these commands rather than a plain `up -d --build`, which with the bundled database takes the old version down before it finds out that `migrate` failed. No data is lost, but the app stays down until `migrate` succeeds. `P3005 The database schema is not empty` means the database has tables but no migration history, so nothing was changed. Back it up, then [baseline it](https://pris.ly/d/migrate-baseline) before trying again.

**This version adds a database column** (when each message was last tried), so migrate before starting it, as above.

**Email is now really sent.** Earlier versions only wrote messages to the server log.

- **Saved mail servers are turned off by this upgrade.** The provider is set to "None" and the rest of the settings are kept. Open **Admin Settings > Email**, check that the server, username and From Email are yours, choose the provider again, save, and press **Send a test email to me**. A server set with the `EMAIL_SERVER_*` variables is not affected. This is a database migration, so follow [the upgrade commands](#upgrade-commands); other installs must run `prisma migrate deploy` (see [Running Migrations](#running-migrations-in-production)).
- Password reset links, scheduling notices and messages to members now go out through your mail server. With nothing set up, the app says so and records nothing as sent.
- A username and password are only sent over an encrypted connection: port 465, or a server that offers STARTTLS.
- Scheduling notices and reminders now respect each member's email switch, on the member's page. Reminders go only for published periods, and never for past dates.
- Reset links are no longer written to the log. If you copied them from there, set up email.
- Links in emails start with `CORS_ORIGIN`. Set it to the address people actually open.
- Messages to members now end with an unsubscribe link, unless `CORS_ORIGIN` is unset or `localhost`. It opens a page under `/public/`, so a proxy that serves the app without the bundled nginx must forward `/public/*` to the backend as well as `/api/*`.
- Text messages are turned off. There never was a text message service behind them; old records stay readable.
- Messages sent before this upgrade show "sent" but never left the server.

**Check your settings after this upgrade.** Setup steps 2 to 4 now need an administrator sign-in. Before, anyone who could reach the server could change what they save, without a trace in the audit log. Open **Admin Settings** and check that these are yours:

- Email: server, username and From Email.
- Church: name, address, phone, website, timezone and currency.
- Branding: colour, tagline, and the logo and favicon addresses.

Some other changes can break an existing setup:

- **Port 3001 is reachable from the server itself only.** A proxy or uptime monitor that used `http://your-server:3001` from another machine or container must use port 80. Do not publish 3001 again in an override file: callers who skip nginx could then dodge the sign-in limits.
- **`TRUST_PROXY` now defaults to `1`** there. Set `2` if another proxy stands in front of the bundled nginx. See [Behind a reverse proxy](#behind-a-reverse-proxy-trust_proxy).
- **Single sign-on behind an HTTPS proxy now uses an `https://` callback address.** If you registered the `http://` one with your identity provider, register `https://your-domain.com/api/auth/sso/callback`.
- **Pages can no longer be shown in a frame.** If another website of yours displays one in an `<iframe>`, replace it with a link.

### Stopping the Stack

```bash
# Stop containers -- data in volumes is preserved
docker compose down

# Stop and remove all volumes -- DESTROYS ALL DATA -- development only
docker compose down -v
```

### Viewing Logs

```bash
# Follow all services
docker compose logs -f

# Follow a single service
docker compose logs -f backend
docker compose logs -f frontend
docker compose logs -f db
docker compose logs -f migrate
```

### Volume Persistence

PostgreSQL data is stored in the named Docker volume `postgres_data`, mapped to `/var/lib/postgresql/data` inside the container. This volume persists across `docker compose down` and container restarts. It is only destroyed by `docker compose down -v` or `docker volume rm stewardchms_postgres_data`.

```bash
docker volume inspect stewardchms_postgres_data
```

### Connecting to the Containerized Database

The `db` container exposes port 5432 on the host:

| Field | Value |
|-------|-------|
| Host | `localhost` |
| Port | `5432` |
| Database | Value of `POSTGRES_DB` (default: `stewardchms`) |
| User | Value of `POSTGRES_USER` (default: `steward`) |
| Password | Value of `POSTGRES_PASSWORD` (default: `steward123`) |

```bash
psql -h localhost -p 5432 -U steward -d stewardchms
```

To browse data visually via Prisma Studio (requires `backend/.env` pointing at the container):

```bash
npm run db:studio -w backend
# Opens http://localhost:5555
```

### Nginx Reverse Proxy

The `frontend` container runs nginx on port 80 using `frontend/nginx.conf`. It handles four concerns:

1. **API proxy** — `/api/*` requests are forwarded to `http://backend:3001` inside the Docker network. Headers `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto` are passed on. An `X-Forwarded-Proto` of `http` or `https` from an outer proxy is kept; anything else is replaced with the scheme nginx received.
2. **Public schedule proxy** — `/public/*` requests are forwarded to the backend without authentication (used by the ministry schedule kiosk display).
3. **SPA fallback** — All other paths serve `index.html`, allowing React Router to handle client-side navigation without 404s at the nginx layer.
4. **Static asset caching** — JS, CSS, images, and fonts are served with `Cache-Control: public, immutable` and a 1-year `Expires` header. Gzip is enabled for text responses >= 1024 bytes. `index.html` is sent with `Cache-Control: no-cache`, so browsers pick up a new version after an upgrade. Pages and files cannot be framed by other sites (`X-Frame-Options: DENY`, `frame-ancestors 'none'`).

The frontend container on port 80 is the single public entry point. Port 3001 is published on `127.0.0.1` only, so it cannot be reached from another machine. If something elsewhere used `http://your-server:3001`, point it at port 80 instead.

### Using an Existing Database Container

If you have an existing PostgreSQL container named `stewardchms-db`, use the alternate compose file:

```bash
# One-time: connect your existing DB to the shared network
docker network create stewardchms-network
docker network connect stewardchms-network stewardchms-db

# Run migrations and seed. Repeat after every upgrade (see Upgrading).
docker compose -f docker-compose.existing-db.yml --profile migrate run --rm --build migrate

# Start the app
docker compose -f docker-compose.existing-db.yml up -d --build
```

---

## Production Checklist

Complete every item before exposing the application to real users or church data.

### Security

- [ ] **Generate a strong JWT_SECRET** — minimum 32 characters. The backend exits at startup if the value is shorter or matches a known insecure default.
  ```bash
openssl rand -hex 32
```
- [ ] **Set `NODE_ENV=production`** — enables the `Secure` cookie flag, enforces `JWT_SECRET` length validation, and disables Prisma development warnings.
- [ ] **Change the default admin password** — the setup wizard requires at least 12 characters with at least 3 character types. Do not reuse `admin123`.
- [ ] **Change the default PostgreSQL password** — replace `steward123` in `docker.env` before first deployment.
- [ ] **Set `CORS_ORIGIN` to your actual frontend domain** — must be the exact origin (scheme + hostname + optional port, no trailing slash). Wildcard `*` is rejected at startup in production.
  ```dotenv
CORS_ORIGIN=https://chms.your-church.com
```

### TLS / HTTPS

- [ ] **Configure SSL/TLS** — the nginx container serves HTTP only on port 80. Add TLS at one of these layers:

  **Option A — Nginx with Let's Encrypt (Certbot)**

  Extend `frontend/nginx.conf` to listen on 443:

  ```nginx
server {
    listen 443 ssl;
    ssl_certificate /etc/letsencrypt/live/your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your-domain.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    # ... everything else in the server block of frontend/nginx.conf; keep its map blocks above ...
}
server {
    listen 80;
    return 301 https://$host$request_uri;
}
```

  **Option B — External reverse proxy (Caddy, Traefik, cloud load balancer)**

  Point the proxy at port 80 on the host and let it handle TLS termination. Set `TRUST_PROXY=2` (see [Rate Limiting](#rate-limiting)). Ensure it sets `X-Forwarded-Proto: https`, so single sign-on builds an `https://` callback address.

### Stripe

- [ ] **Configure Stripe keys for production** — enter live keys (`sk_live_...` / `pk_live_...`) in the admin Settings UI. Use test keys (`sk_test_...` / `pk_test_...`) in non-production environments.
- [ ] **Set `STRIPE_WEBHOOK_SECRET`** — register the webhook endpoint in the Stripe Dashboard and add the signing secret to your environment.

### Email

- [ ] **Set up email** and send yourself a test from **Admin Settings > Email**. Without it nobody can reset a password. See [Email](#email).

### Database

- [ ] **Enable PostgreSQL backups** — the `postgres_data` volume is not automatically backed up. Schedule daily `pg_dump` exports stored off-host. See [Database Maintenance](#database-maintenance).

### Monitoring

- [ ] **Configure uptime monitoring** — poll `GET /api/health` every 1–5 minutes and alert on non-200 responses. See [Health Check](#health-check).
- [ ] **Set up log aggregation** — configure Docker logging drivers or pipe `docker compose logs` to a centralized log service.

---

## Email

The app sends plain-text email through one SMTP server. There are two places to configure it:

1. **The environment** (`EMAIL_SERVER_HOST` and `EMAIL_FROM`). When the host is set, this account is used for everything and the saved settings below choose only the sender name and reply-to.
2. **Admin Settings > Email** (or step 4 of the setup wizard), when the environment has no host. Choose SMTP, or SendGrid with an API key, and give a From Email that your mail provider allows you to send from.

With neither, sending fails with "Email is not set up" and the password reset page says that this site cannot send email.

The environment wins even when it is incomplete: with `EMAIL_SERVER_HOST` set and no valid `EMAIL_FROM`, email is off, the server logs a warning at startup, and the saved settings are not used. A public demo uses this (`EMAIL_SERVER_HOST=disabled`), so that nobody can make it send mail.

| Variable | Default | Description |
|----------|---------|-------------|
| `EMAIL_SERVER_HOST` | none | SMTP server. Setting it switches to the environment account. |
| `EMAIL_SERVER_PORT` | `587` | `465` uses TLS from the start. Other ports use STARTTLS when offered, and require it when a username is set. |
| `EMAIL_SERVER_USER` | none | Leave unset for a relay that needs no sign-in. With it set, the server must offer STARTTLS (or use port 465), so the password is never sent unencrypted. |
| `EMAIL_SERVER_PASSWORD` | none | |
| `EMAIL_FROM` | none | Required with the host. An address, or `Name <address>`. |

With the environment account, each message is sent as **the church's From Name** (or its church name) at the `EMAIL_FROM` address, and **replies go to the church's From Email** if it has one.

**Hosted installs** (with `PLATFORM_ROOT_DOMAIN` set) must use the environment account: a church's saved mail server is never connected to. Links in emails use the church's own address, `https://{slug}-stewardchms.app.<root>`. Self-hosted installs use `CORS_ORIGIN`. The address is never taken from the request. Church-wide messages carry an unsubscribe link at that address; see [Unsubscribing](domains/communications.md#unsubscribing).

A mail server's TLS certificate must be valid. Changing the SMTP host in Admin Settings clears the saved password, which then has to be entered again.

The SMTP password and SendGrid key saved in Admin Settings are stored unencrypted in the database. Protect database access and backups.

To try it without sending anything, run a local mail catcher such as Mailpit and point `EMAIL_SERVER_HOST` at it. With `NODE_ENV=development` and no email set up, messages are printed to the server log instead; this never happens in production.

---

## Stripe Integration

### Overview

Stripe powers the online giving feature. The integration is optional — when Stripe keys are not configured the giving endpoint returns `503 Service Unavailable` and the giving UI is hidden.

### Configuration

Stripe keys are stored in the database via the admin Settings UI:

- `stripe.public_key` — Stripe publishable key, returned to the frontend via `GET /api/online-giving/config`
- `stripe.secret_key` — Stripe secret key, used server-side only and never returned to clients

The webhook signing secret is read from the environment:

```dotenv
STRIPE_WEBHOOK_SECRET=whsec_...
```

Add this to `docker.env` (Docker deployments) or `backend/.env` (local development).

### Test vs Live Keys

| Environment | Secret Key Prefix | Publishable Key Prefix |
|-------------|------------------|------------------------|
| Test | `sk_test_...` | `pk_test_...` |
| Live (production) | `sk_live_...` | `pk_live_...` |

Configure test keys in the admin Settings UI during development. Switch to live keys only when ready to accept real donations.

### Webhook Endpoint

```
POST /api/online-giving/webhook
```

Register this URL in the Stripe Dashboard under **Developers → Webhooks**.

**Events handled:**

| Event | Action |
|-------|--------|
| `payment_intent.succeeded` | Creates or updates a `Donation` record with `stripeStatus: 'succeeded'` |
| `payment_intent.payment_failed` | Updates the donation's `stripeStatus` to `'failed'` |

All other event types are acknowledged with `{ received: true }` but not acted on. Every request is signature-verified using `STRIPE_WEBHOOK_SECRET`. Requests with an invalid or missing signature return `400 Bad Request`.

### Testing Locally with the Stripe CLI

```bash
# Install and authenticate
stripe login

# Forward events to the local backend
stripe listen --forward-to localhost:3001/api/online-giving/webhook
```

The CLI prints a temporary signing secret such as `whsec_abc123...`. Add it to `backend/.env`:

```dotenv
STRIPE_WEBHOOK_SECRET=whsec_<value-from-cli>
```

Trigger a test event:

```bash
stripe trigger payment_intent.succeeded
```

---

## Environment Variables Reference

### Backend (`backend/.env` or Docker environment block)

| Variable | Required | Default | Description | Example |
|----------|----------|---------|-------------|---------|
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string | `postgresql://steward:pass@localhost:5432/stewardchms` |
| `JWT_SECRET` | **Yes** (production) | `dev-secret-change-in-production` | Signing secret for JWT tokens. Min 32 characters; startup fails in production without a valid value. | Output of `openssl rand -hex 32` |
| `NODE_ENV` | No | `development` | Runtime environment. Must be `production` in all deployed environments. | `production` |
| `PORT` | No | `3001` | TCP port the Express server listens on | `3001` |
| `CORS_ORIGIN` | No | `http://localhost:5173` | Exact allowed CORS origin. Wildcard `*` is rejected in production. | `https://chms.your-church.com` |
| `TRUST_PROXY` | No | `0` (`1` in the bundled compose files) | How many reverse proxies stand in front of the backend. See [Behind a reverse proxy](#behind-a-reverse-proxy-trust_proxy). | `1` |
| `JWT_EXPIRES_IN` | No | `7d` | JWT token lifetime. Format: number + unit (d=days, h=hours, m=minutes, s=seconds). | `7d` |
| `ADMIN_EMAIL` | No | `admin@stewardchms.local` | Email for the seeded admin account | `admin@your-church.com` |
| `ADMIN_PASSWORD` | No | `admin123` | Password for the seeded admin account. **Must be changed before production.** | Strong 12+ char password |
| `ADMIN_NAME` | No | `System Administrator` | Display name for the seeded admin | `John Smith` |
| `EMAIL_SERVER_HOST`, `EMAIL_FROM` and others | No | — | See [Email](#email). | `smtp.example.com` |
| `STRIPE_WEBHOOK_SECRET` | No | — | Stripe webhook signing secret. Required to process Stripe webhook events. | `whsec_abc123...` |

### Docker Compose (`docker.env`)

These variables configure the `db` container and are interpolated into the `backend` and `migrate` service environment blocks:

| Variable | Default | Description |
|----------|---------|-------------|
| `POSTGRES_USER` | `steward` | PostgreSQL user created inside the container |
| `POSTGRES_PASSWORD` | `steward123` | PostgreSQL password. **Change before deployment.** |
| `POSTGRES_DB` | `stewardchms` | PostgreSQL database name |

All backend variables listed above are also valid in `docker.env`.

### Generating JWT_SECRET

Use any of these commands to produce a cryptographically random 64-character hex string:

```bash
# OpenSSL (Linux, macOS, WSL)
openssl rand -hex 32

# Node.js
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Python
python3 -c "import secrets; print(secrets.token_hex(32))"
```

Set the output as the value of `JWT_SECRET`.

---

## Health Check

### Endpoint

```
GET /api/health
```

No authentication required. Safe to call from external monitors.

### Response

```json
{
  "status": "ok",
  "timestamp": "2026-05-30T00:00:00.000Z",
  "service": "StewardChMS API"
}
```

Returns HTTP `200` when the API process is running. A `200` confirms the Node.js process is alive and accepting requests. The endpoint does not currently check database connectivity.

### Docker Healthcheck Configuration

Both `backend/Dockerfile` and `docker-compose.yml` configure the same healthcheck:

```yaml
healthcheck:
  test: ["CMD", "wget", "--no-verbose", "--tries=1", "--spider", "http://localhost:3001/api/health"]
  interval: 30s
  timeout: 10s
  start_period: 10s
  retries: 3
```

The `frontend` service depends on `backend` reaching the `healthy` state (`condition: service_healthy`) before starting, ensuring nginx does not serve traffic until the API is ready.

### Uptime Monitoring

Point your monitoring service at `https://your-domain.com/api/health`. A `200` response with `"status": "ok"` is the success condition. Alert on non-200 responses or response times over 2 seconds.

---

## Database Maintenance

### Running Migrations in Production

Use `migrate deploy` in production — never `migrate dev`, which can interactively prompt for a database reset.

```bash
# From the project root
npx prisma migrate deploy --schema=backend/prisma/schema.prisma

# Inside the Docker stack (re-runs the migrate service)
docker compose --env-file docker.env run --rm migrate
```

`migrate deploy` applies all pending migrations in order without prompting. Already-applied migrations are skipped, making it safe to run multiple times.

### Re-Seeding

The seed script is idempotent for permissions, roles, and message templates. Run it any time a release adds new permissions:

```bash
# Local
npm run db:seed -w backend

# Docker
docker compose --env-file docker.env run --rm migrate sh -c "npm run db:seed"
```

The script does not overwrite the primary admin account or change the seed account password if those already exist.

### Demo Data

```bash
# Load demo data (additive)
npm run db:seed-demo -w backend

# Reset to a clean demo state -- DESTRUCTIVE, removes existing data first
npm run db:seed-demo:reset -w backend
```

Do not run the demo seed in production.

### Destructive Reset (Development Only)

```bash
# Drops and recreates the database, runs all migrations, then re-seeds
npx prisma migrate reset --schema=backend/prisma/schema.prisma
```

Prisma blocks this command in production environments.

### Backup Strategy

**Manual backup:**

```bash
# Dump from the running Docker container
docker exec stewardchms-db pg_dump -U steward stewardchms > backup-$(date +%Y%m%d-%H%M%S).sql

# Restore from a dump
docker exec -i stewardchms-db psql -U steward stewardchms < backup-20260530-000000.sql
```

**Recommended automated schedule:**

1. Daily `pg_dump` compressed to `.sql.gz`
2. Retain 30 days of daily backups
3. Retain 12 months of monthly snapshots
4. Store backups off-host (S3, Backblaze B2, or equivalent object storage)

Example cron job on the Docker host:

```bash
# /etc/cron.d/stewardchms-backup
0 2 * * * root docker exec stewardchms-db pg_dump -U steward stewardchms | gzip > /backups/stewardchms-$(date +\%Y\%m\%d).sql.gz
```

---

## Security Hardening

### Helmet.js Security Headers

The backend applies [Helmet](https://helmetjs.github.io/) as the first middleware layer:

```typescript
app.use(helmet())
```

This automatically sets `X-Content-Type-Options: nosniff`, `X-Frame-Options`, `X-DNS-Prefetch-Control`, `Referrer-Policy`, and `Strict-Transport-Security` (when `NODE_ENV=production`).

### Rate Limiting

These rate limiters protect the API:

| Limiter | Window | Limit | Applied To |
|---------|--------|-------|------------|
| `loginRateLimiter` | 15 min | 5 failures per address | `POST /api/auth/login` |
| `accountLoginRateLimiter` | 24 hours | 500 failures per account, from all addresses | `POST /api/auth/login` |
| `ssoRateLimiter` | 15 min | 5 failures per address | `GET /api/auth/sso/start` and `/callback` |
| `apiRateLimiter` | 1 min | 100 requests | All `/api/*` routes (global) |
| `unsubscribeRateLimiter` | 1 min | 600 requests per address | `/public/unsubscribe/*` |
| `passwordResetRateLimiter` | 1 hour | 10 requests per address | `POST /api/auth/forgot-password` |

Rate limit headers follow the standard `RateLimit-*` format. The Stripe webhook (`POST /api/online-giving/webhook`) is not subject to the general limit.

The account limit also lets someone lock another person out of password sign-in for up to 24 hours, and do it again afterwards. It takes 500 wrong passwords: one address cannot do it (the per-address limit stops it at 480 a day), two can in about 12 hours (a home with both IPv4 and IPv6 counts as two), and 100 at once can do it immediately. Resetting the password does not unlock it. Single sign-on, if you have set it up, is not affected, and restarting the backend clears the counter. When a locked account is first refused, the audit log records it.

The reset limit is counted per address, so everyone on one network, such as a church's Wi-Fi, shares it.

#### Behind a reverse proxy: `TRUST_PROXY`

Limits are counted per visitor address. Behind a proxy the app sees only the proxy's address, so all visitors share one limit, including the sign-in limit. Set `TRUST_PROXY` to the number of proxies between the visitor and the backend. Each must add the address it received the request from to `X-Forwarded-For`, without a port: with one, every connection counts as a new visitor.

| Setup | `TRUST_PROXY` |
|-------|---------------|
| Backend reached directly | unset or `0` |
| One proxy in front of the backend | `1` |
| Bundled docker-compose (its nginx is the only proxy) | `1`, already the default |
| Another proxy in front of that nginx | `2` |

Only a whole number is accepted; anything else stops the server at startup. A number higher than the real count, or a backend or nginx that visitors can reach while skipping a proxy, lets them claim any address and dodge the limits. With `2`, make sure port 80 is reachable only by your outer proxy.

Some Docker setups (Docker Desktop, rootless Docker) hide visitor addresses from nginx. There, visitors still share one limit.

### CORS

```typescript
app.use(cors({
  origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  credentials: true,
}))
```

- `credentials: true` is required for the `steward_session` cookie to be sent in cross-origin requests.
- In production, `CORS_ORIGIN` must be the exact URL of the frontend (no trailing slash, correct scheme and port).
- Wildcard `*` is rejected at startup in `NODE_ENV=production`.

### JWT and Cookie Security

Sessions use httpOnly cookies named `steward_session`. Cookie options in production:

```
HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800
```

- `Secure` is set automatically when `NODE_ENV=production`, whatever the request headers say. Browsers then send the cookie over HTTPS only (and to `localhost`).
- `SameSite=Strict` prevents the session cookie from being sent in cross-site requests, mitigating CSRF.
- The API also accepts `Authorization: Bearer <token>` headers as a fallback for non-browser API clients.

### Token Revocation

When a user logs out, the token's `jti` (unique ID) is written to the
`revoked_tokens` table, and `verifyToken()` checks that table on every
authenticated request. So a logout is a logout on every instance, and it
survives a restart.

This replaced an in-memory array, which was correct on one process and wrong on
two: a second instance never heard about the logout, so the "revoked" token kept
working there until it expired on its own, up to seven days later. It also
emptied on every deploy.

A table rather than Redis, deliberately. Congregation already has a database and
does not already have a Redis, and one more piece of infrastructure to run is a
real cost for a church hosting its own copy. If you are already running Redis
for other reasons, swapping the two functions in `backend/src/lib/security.ts`
is a contained change — but do not add Redis for this alone.

**Two properties worth knowing before you tune anything:**

- **There is no cache in front of the lookup.** A cache with any staleness at
  all means a logged-out token still works for that long, which is the exact
  thing this exists to prevent. It is one primary-key lookup on a small table.
- **A database failure does not sign everyone out.** If the table cannot be
  read, a validly-signed token is honoured and the failure is logged. Refusing
  every signed-in request during a blip is a worse outage than honouring a token
  somebody logged out of minutes ago.

Rows are deleted an hour at a time once `expiresAt` has passed, because a token
past its own expiry fails verification before the blacklist is ever consulted.

### Password Policy

All password changes and new account creation enforce:

- Minimum 12 characters
- At least 3 of the 4 character types: lowercase, uppercase, digit, special character
- Rejection of all-same-character strings, sequential runs (123, abc), and the words `password`, `admin`, `qwerty`

---

## CI/CD Integration

### What the GitHub Actions Workflow Does

The workflow at `.github/workflows/ci.yml` runs on every push and pull request to `main`. Five jobs run in parallel:

| Job | Description | Depends On |
|-----|-------------|------------|
| `lint` | Runs `npm run lint` across all workspaces using ESLint | None |
| `typecheck` | Generates Prisma client, then runs `npm run typecheck` | None |
| `test` | Generates Prisma client, deploys migrations, runs `npm test` against a real PostgreSQL 16 service | None |
| `security` | Runs `npm audit` (fails on any finding) and greps source for `admin123` | None |
| `build` | Builds the `shared` package then the `frontend` | lint, typecheck |

The `test` job provisions PostgreSQL 16 as a GitHub Actions service container:

```yaml
services:
  postgres:
    image: postgres:16-alpine
    env:
      POSTGRES_USER: test
      POSTGRES_PASSWORD: test
      POSTGRES_DB: stewardchms_test
```

Test environment variables:

```yaml
env:
  DATABASE_URL: postgresql://test:test@localhost:5432/stewardchms_test
  JWT_SECRET: test-secret-for-ci-only
  NODE_ENV: test
```

The `security` job runs `npm audit` and fails on a finding of any severity. A newly published advisory can therefore fail a pull request that changed no dependencies; update the affected package to clear it. The job also greps for `admin123` in TypeScript source files and emits a warning if found.

### Adding a Deploy Step

Extend the workflow with a `deploy` job that runs after all checks pass on `main`:

```yaml
deploy:
  name: Deploy
  runs-on: ubuntu-latest
  needs: [lint, typecheck, test, build]
  if: github.ref == 'refs/heads/main' && github.event_name == 'push'
  steps:
    - uses: actions/checkout@v4

    - name: Deploy to production via SSH
      uses: appleboy/ssh-action@v1
      with:
        host: ${{ secrets.DEPLOY_HOST }}
        username: ${{ secrets.DEPLOY_USER }}
        key: ${{ secrets.DEPLOY_KEY }}
        script: |
          cd /opt/stewardchms
          git pull origin main
          docker compose --env-file docker.env up -d --build
          docker compose --env-file docker.env run --rm migrate
```

### Required GitHub Actions Secrets

Add these under **Settings → Secrets and variables → Actions** in the repository:

| Secret | Used By | Description |
|--------|---------|-------------|
| `DEPLOY_HOST` | deploy job | Hostname or IP of the production server |
| `DEPLOY_USER` | deploy job | SSH username on the production server |
| `DEPLOY_KEY` | deploy job | Private SSH key (PEM format) for the deploy user |

Production secrets (`JWT_SECRET`, `DATABASE_URL`, `POSTGRES_PASSWORD`, `STRIPE_WEBHOOK_SECRET`) must **not** be stored in GitHub Actions. They live exclusively in the `docker.env` file on the production host.
