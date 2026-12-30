# Stride

Running coach app. Next.js app router, Supabase, Stripe, Claude for the coaching texts.

## Commands
<!-- Keep this list in the same order as the scripts in package.json -->

- `npm run dev` starts the site on port 3000
- `npm run test` runs vitest
- `npm run db:reset` rebuilds the database on your own machine

## How things are organised

- `src/lib/guard.ts` holds sign-in and usage helpers for the API routes
- `src/lib/payments.ts` is the only file that talks to Stripe checkout
- Tables, policies and buckets live in `supabase/migrations`

## Style

- Money is always in cents
- Use zod for anything that comes from the browser
- Keep replies to members short and friendly
