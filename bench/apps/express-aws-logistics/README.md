# Parcelway

Parcelway books parcels, plans courier rounds and shows people where their parcel is.

- **Customers** book parcels, pay from a wallet, print labels and share a tracking link.
- **Companies** do the same through the partner API and get a callback for every scan.
- **Couriers** sign in with a code by text message, see their round and add photos.
- **Dispatchers** hand out parcels on `/static/dispatch.html`.
- **The office** uses the admin pages on `/admin`.

## What is where

| Folder | What it holds |
| --- | --- |
| `src/routes`, `src/services` | The API (Express, plain SQL with `pg`) |
| `src/admin` | The admin pages, rendered on the server |
| `src/worker.ts` | Reads depot scans from the queue and updates parcels |
| `lambdas/scan-ingest` | Receives scans from the handheld scanners |
| `lambdas/proof-thumbnails` | Makes small versions of the delivery photos |
| `infra` | Terraform for AWS |
| `migrations` | The database, one file per step |

## Run it on your computer

You need Node 20, Docker and the Postgres command line tools. Labels also need `zint`.

```sh
cp .env.example .env
docker compose up -d
npm install
npm run db:reset-local
npm run dev
```

The API is on http://localhost:8080 and mails show up on http://localhost:8025. To get an admin, register
and then run `UPDATE users SET role = 'admin' WHERE email = '...'` in your local database.

`npm test` runs the tests, `npm run typecheck` checks the types.

## Partner API

Everything is under `/partner/v1`. Create a key with `POST /api/company/keys` and send it as
`Authorization: Bearer <key>`.

| Call | What it does |
| --- | --- |
| `GET /parcels` | The last 50 parcels of the company |
| `POST /parcels` | Books a parcel and pays it from the wallet of the owner |
| `GET /widget/orders` | The order box for shop pages, send the company number in `x-company-id` |

Set the callback address with `PUT /api/company/callback`. Each callback has an `x-parcelway-signature` header:
the HMAC-SHA256 of the body with the `signingSecret` from the answer to that call.

## Staff tools

The warehouse tools call `/internal` through the staff gateway. The gateway signs the time, method, path and
staff number of each request with `GATEWAY_SECRET` and sends the result in `x-gateway-signature`.

## Going live

A push to `main` starts `.github/workflows/deploy.yml`. It builds the image, updates the database, rolls out the
API and the worker, and updates both functions. Changes in `infra` are applied by hand with `terraform apply`.

Put the values for `DATABASE_URL`, `SESSION_SECRET`, `GATEWAY_SECRET` and the scanner key in Secrets Manager. The
mail and payment settings are in the GitHub secret `ENV_PRODUCTION`.

### Franchise depots

Some depots run everything on one rented server. Copy `docker-compose.prod.yml` and `deploy/` to the server, write
`depot.env` (same names as `.env.example`, with `NODE_ENV=production`), set `PARCELWAY_IMAGE` and run

```sh
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml run --rm api node dist/scripts/migrate.js
```

Add `scripts/backup-db.sh` to cron for a nightly dump to S3.
