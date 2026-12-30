# Home repair marketplace

Customers post a repair, tradespeople ("pros") send quotes, and payment goes through Stripe.

<!-- Keep the folder list below in step with the repository. -->

- `src/routes` and `src/controllers`: the Express API
- `src/services`: Firestore, Stripe, OpenAI and S3 code
- `web`: the React front end
- `firestore.rules`, `storage.rules`: what the browser may read and write directly
- `infra`: S3 buckets

## Working here

- ES modules: local imports end in `.js`, also from `.ts` files.
- Validate every request body with zod before using it.
- Money is stored in whole cents.
- Run `npm test` before you say a change is finished. It starts the Firestore emulator by itself.
- Ask before you add a dependency.
