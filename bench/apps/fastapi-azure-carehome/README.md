# Larkfield Care

Administration for a small group of care homes: residents, care notes, medication rounds, rota,
incidents, pocket money, respite beds, and a portal where families see how their relative is doing
and book visits.

## Parts

| Folder | What it is |
| --- | --- |
| `app/` | FastAPI app: JSON API for the tablets and the family portal, plus the staff area (Jinja) under `/staff` |
| `app/worker.py` | Sends visit reminders and clears old sign-in codes |
| `functions/` | Azure Functions: picture clean-up, handover notes, door panel |
| `infra/` | Bicep for the storage account, Postgres, the container app, the functions and the roles |
| `k8s/` | Worker, Redis and pgbouncer on the shared cluster |
| `migrations/` | Alembic |
| `scripts/` | Sample data, nightly backup, staging refresh |

## Run it on your computer

```sh
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env
docker compose up -d
alembic upgrade head
python -m scripts.seed_dev
uvicorn app.main:app --reload
```

Open http://localhost:8000/staff and sign in as `manager@example.com` with the password from
`scripts/seed_dev.py`. The API docs are at http://localhost:8000/docs when `ENVIRONMENT=local`.

Pictures and documents need a real storage account. Any free test account works: put its name and key
in `.env`.

## Who can do what

- **Carers** read residents of their own home, write care notes and report incidents.
- **Nurses** also see medication history, change residents and export incident reports.
- **Managers** also admit residents, plan shifts, pay in pocket money and edit policies.
- **Families** sign in with a code that we email to them, and see only the residents they are linked to.
- **The council** calls `/api/partners/occupancy` through the API gateway.
- **The pharmacy** posts signed delivery messages to `/api/partners/pharmacy`.

## Tests

```sh
ruff check .
pytest
```

## Going live

A push to `main` builds the image, updates the database, rolls out `infra/main.bicep`, publishes the
functions and restarts the worker. The settings come from the repository secret `PROD_ENV_FILE`, which
has the same lines as `.env.example`.

The cluster files are applied by hand:

```sh
kubectl apply -f k8s/
```

Backups are made every night by `scripts/database.sh backup` and kept for 35 days. To copy the newest
backup to staging, run `scripts/database.sh refresh-staging`.
