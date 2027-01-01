import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  return {
    plugins: [react()],
    server: { port: 5173 },
    build: { sourcemap: false },
    define: {
      __SITE__: JSON.stringify({
        apiUrl: env.VITE_API_URL,
        postersUrl: "https://marlowe-posters-prod.s3.eu-west-1.amazonaws.com",
        newsletterUrl: "https://api.pigeonpost.example/v2/lists/marlowe-news/members",
        newsletterKey: env.NEWSLETTER_API_KEY,
      }),
    },
  };
});
