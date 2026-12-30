# The web app

`apps/web` is a dashboard for teams: scores over time, findings by severity, who is changing which files on any machine, and a remote MCP server so Claude or ChatGPT can answer "is my project safe to launch?".

Scans never run on the server. They run on your machine or in GitHub Actions, and `notcooked push` uploads the findings only: rule, file, line, explanation and fix. No source files are uploaded. A finding can name a function, table or package. `notcooked push --dry-run` prints exactly what would be sent.

## Run it locally

```powershell
npm install
npm run build:packages
Copy-Item apps/web/.env.example apps/web/.env.local
npm run web
```

Open http://localhost:3000 and sign in with any name. This development sign-in only works on localhost. Without `DATABASE_URL` the app keeps its data in an embedded Postgres in `apps/web/.data/`.

## Connect a project

1. In the app, create a project, then a token under **Tokens and members**.
2. In the project's folder, link it. NotCooked asks for the token and stores it outside the repository.

   ```powershell
   notcooked link http://localhost:3000
   ```
3. Upload a scan. Add `--brain` to share the conventions and decisions you wrote as well.

   ```powershell
   notcooked push
   ```

Once a project is linked, claims made by the command line, the MCP server and the Claude Code hooks are shared with the team. If the app cannot be reached, local claims keep working.

## Deploy it

You need a Postgres 15+ database (Supabase works), a Node host (Vercel works) and a GitHub OAuth app.

1. **GitHub:** create an OAuth app under Settings → Developer settings. Its callback address is `<APP_URL>/auth/github/callback`.
2. **Database:** apply the migrations over the direct connection, not a transaction pooler.

   ```powershell
   $env:DATABASE_URL = "postgres://..."; npm run migrate -w notcooked-web
   ```
3. **Host:** set the project root to `apps/web`, and the build command to `cd ../.. && npm run build:packages && npm run build -w notcooked-web`. Set these variables:

   | Variable | Value |
   |---|---|
   | `APP_URL` | The public https address |
   | `DATABASE_URL` | Postgres connection. On Supabase, use the pooler address |
   | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From the OAuth app |
   | `DATABASE_POOL` | Connections per instance (default 5) |

   Leave `NOTCOOKED_DEV_LOGIN` unset.

The database user must own the tables and be allowed to `set role notcooked_app`, which the migration sets up. On Supabase that is the `postgres` user.

Before opening sign-up to the public, put a rate limit in front of `/oauth/register`, `/oauth/token` and `/auth/*` at your host or CDN. The app has none of its own.

**Not tested yet:** sign-in with a real GitHub OAuth app, and running on Vercel or Supabase. The tests cover the built server with a real Postgres driver and an embedded Postgres.

## Remote MCP

Add `<APP_URL>/api/mcp` as a custom connector in Claude or ChatGPT. You sign in and approve it once. It can read, never change:

| Tool | What it returns |
|---|---|
| `notcooked_list_projects` | Your projects with their latest score |
| `notcooked_get_findings` | Findings from the latest scan of a branch, and whether it is ready to launch |
| `notcooked_list_claims` | Who is changing what |
| `notcooked_get_conventions` | Conventions and decisions uploaded with `notcooked push --brain` |

`get_context` is only in the local MCP server, because the web app has no code to search.

## How accounts are kept apart

- Every query for a signed-in user or a project token runs as the database role `notcooked_app` with the caller's id set for that transaction. Row-level security decides what it can see. A forgotten filter in the app returns nothing instead of someone else's data.
- Only sign-in, OAuth and token lookups run as the owner role, in `lib/auth.ts` and `lib/oauth.ts`.
- Session ids, project tokens and OAuth tokens are stored as hashes. Project tokens reach one project and cannot read findings back.
- OAuth uses PKCE and exact redirect addresses. Refresh tokens rotate, and reusing an old one disconnects that app.
