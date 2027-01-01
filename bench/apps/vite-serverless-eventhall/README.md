# Marlowe Halls

Tickets, gift vouchers and hall hire for the three Marlowe event halls.

## Parts

| Folder      | What it is                                                                 |
| ----------- | -------------------------------------------------------------------------- |
| `web`       | The website: React and Vite, with the staff pages under `/admin`            |
| `api`       | The API: AWS Lambda, DynamoDB, S3, SQS and Cognito, deployed with Serverless |
| `boxoffice` | The till in the foyer: Express and PostgreSQL on one EC2 machine             |
| `infra`     | The CDK stack: network, database, box-office server, website, deploy role    |
| `scripts`   | Deployment, backup and local helpers                                         |

## Run it locally

You need Node 22 and Docker.

```bash
npm install
cp web/.env.example web/.env
cp boxoffice/.env.example boxoffice/.env
bash scripts/dev-reset.sh
npm run dev:boxoffice
npm run dev:web
```

`scripts/dev-reset.sh` starts PostgreSQL in Docker, runs the migrations and adds a practice manager
(`manager@localhost.test`). The website talks to the API address in `web/.env`, so point it at your own stage:

```bash
cd api
npx serverless deploy --stage dev-yourname
```

## Deploy

A push to `main` runs `.github/workflows/deploy.yml`, which deploys the CDK stack, the API, the website and the
box office in that order. The CloudFormation role `marlowe-cfn-exec` is made once by hand in the AWS account.

Parameters that have to exist in the SSM Parameter Store before the first API deploy:

- `/marlowe/prod/payments-secret-key`
- `/marlowe/prod/payments-webhook-secret`

Comment `/preview` on a pull request to get a preview of the website.

## Box office

The till runs under PM2 behind nginx in `/srv/boxoffice`. The settings of the machine are in
`/srv/boxoffice/.env`; `boxoffice/.env.example` lists them. To add the first manager, insert a row in `clerks`
and use "Forgot password" on the till page.

`scripts/backup-boxoffice.sh` runs every night from cron on the same machine.

## Event status

The control room can delay or cancel a show. Its page posts to the address of the `eventStatus` function:

```json
{ "eventId": "evt_123", "status": "delayed", "note": "Doors open at 20:15" }
```

## Guest lists

`nightlyExport` writes a guest list for every event of the next day to the exports bucket. The door page at
`/door` shows the same list live.
