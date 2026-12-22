import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Small font files would be inlined as data: URLs, which the site's Content-Security-Policy blocks. Keep them as files.
  build: { assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined) },
  server: {
    port: 5173,
    // In dev, forward API calls to the local Worker (npm run dev:api).
    proxy: { "/api": "http://localhost:8787" },
  },
});
