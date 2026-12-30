# NotCooked

Finds the security and quality mistakes AI-written code keeps making, gives coding agents the code a task needs, and keeps parallel agents off each other's files.

Requires Node 24 or newer.

```sh
npx notcooked audit         # the whole codebase: every rule, git history, places to read by hand
npx notcooked design        # how the project is built, compared with what large companies have published
npx notcooked scan          # findings and a 0-100 score
npx notcooked init          # connect Claude Code and other agents
npx notcooked check         # only what you changed, and what it broke
npx notcooked report        # a security report to hand to a client
npx notcooked probe https://your-site.example   # open admin pages, exposed .env and .git, source maps, headers
```

It checks Next.js, Express, FastAPI, Flask and Supabase projects written in TypeScript, JavaScript, Python and Postgres SQL: missing sign-in checks, injection, open row-level security, leaked keys, unverified webhooks, retired encryption, imports of files and packages that do not exist, copied functions and more. `notcooked rules` lists them all.

Everything runs on your machine. Nothing is sent anywhere unless you run `scan --online` (looks up package names on npm and PyPI), `audit --online` (also sends package names and versions to osv.dev), `probe` (visits the site you name) or connect the project to a NotCooked web app with `link`.

MIT licensed.
