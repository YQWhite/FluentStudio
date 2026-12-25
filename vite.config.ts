import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fluentI18n } from './scripts/i18n-plugin.mjs';
export default defineConfig({
  plugins: [fluentI18n(), react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:3199",
      "/gsi": "http://127.0.0.1:3199",
      "/uploads": "http://127.0.0.1:3199",
      "/socket.io": { target: "http://127.0.0.1:3199", ws: true },
    },
  },
  build: { target: "es2022", sourcemap: true },
  worker: { format: "es" },
});
// love u,thank u.
