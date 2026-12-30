# Bazaarly

React (Vite) storefront, Firebase for auth/data/files, Express API in `server/`.

- Run the web app with `npm run dev`, the API with `npm run server`.
- Test data goes into the emulator only (`npm --prefix server run seed:emulator`).
- Prices are shown in rupees; Razorpay expects paise.
- Some listings are in Hindi (नमस्ते, धन्यवाद) so keep text handling Unicode-safe ✓
- Never use `--dangerously-skip-permissions` on this repository.
