import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from 'node:url';
import { fluentI18n } from './scripts/i18n-plugin.mjs';
import { controlSearchPlugin } from './scripts/search-index.mjs';
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [controlSearchPlugin(), fluentI18n(), react()],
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
  build: {
    target: "es2022", sourcemap: true,
    // Keep the icons used by many panels in one tree-shaken request.
    rolldownOptions: { output: { codeSplitting: { groups: [
      { name: 'icons', test: /[\\/]node_modules[\\/]lucide-react[\\/]/, includeDependenciesRecursively: false },
    ] } } },
  },
  worker: { format: "es" },
});
// love u,thank u.
