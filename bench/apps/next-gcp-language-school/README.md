# Tidewater Language School

The website of a small language school in Porto. Students find lessons, pay with credits, join online lessons, hand in homework and get a certificate for every level they finish.

## What it does

- **Lessons**: search by language, level or topic. A booking takes one seat and the credits of the lesson. It can be cancelled until a day before the start.
- **Credits**: bought in packs through Paylane, added with a gift code, or paid by a company through the company portal.
- **Online lessons**: a button on the lesson page opens the video room. Students who were in the lesson can watch the recording afterwards.
- **Homework**: PDF, JPG or PNG, for the student and the teacher of the lesson.
- **Certificates**: a PDF after eight lessons in one level. Employers can check the number at `/certificates/<number>`.
- **Teachers** (`/teach`): classes, homework, profile, and an iCal address that is read every hour.
- **Office** (`/admin`): lessons, recordings, gift codes, teachers and the student list.
- **Classroom tablets** send the attendance list to `/api/attendance`.

## How it is built

| Part | Where |
| --- | --- |
| Website | Next.js app router in `src/`, Prisma and Postgres |
| Background work | Pub/Sub and Cloud Scheduler call `/api/tasks/<job>` |
| Certificates | Cloud Function in `functions/certificates` |
| Cloud | Terraform in `infra/`: Cloud Run, Cloud SQL, Cloud Storage, Pub/Sub, Cloud CDN |
| Pipelines | GitHub Actions in `.github/workflows` |

Code that talks to the database for a feature is in `src/services`. Shared helpers are in `src/lib`.

## Work on your own computer

You need Node 22 and Docker.

```sh
cp .env.example .env
docker compose up -d
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

The demo accounts are `student@example.test`, `teacher@example.test` and `office@example.test`. The password is in `prisma/seed.ts`. Mails of the app arrive at http://localhost:8025.

Payments and files need their own test settings in `.env`. Without them the other pages still work.

To make certificates locally:

```sh
cd functions/certificates
npm install
npm run build
npm start
```

## Put it online

1. `terraform init` and `terraform apply` in `infra/`.
2. Add the values of `paylane-secret-key`, `paylane-webhook-secret`, `portal-signing-secret` and `web-env` in Secret Manager. `web-env` has the same form as `.env.example` and holds the `SMTP_` and `VIDEO_ROOM_` settings.
3. Set the secret `DATABASE_URL` in the production environment of the GitHub repository.
4. Push to `master`. The Deploy workflow builds the image, updates the tables and starts the new version.

Every pull request gets a preview site. The address is in a comment on the pull request.
