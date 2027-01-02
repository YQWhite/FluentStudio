import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fluentI18n } from './scripts/i18n-plugin.mjs';

const gameAssets = "api/lan/game-assets";

// Keep the desktop renderer and LAN renderer on the same map code. Only the
// LAN build sends its map requests through the pairing cookie's path.
const lanRadarMaps = () => ({
  name: "lan-radar-maps",
  transform(code: string, id: string) {
    if (!id.replaceAll("\\", "/").endsWith("/src/radar/engine.ts")) return;
    const desktopPath = "/assets/logos/radars/";
    if (!code.includes(desktopPath)) this.error("RadarEngine map URL changed");
    return code.replace(desktopPath, `/${gameAssets}/`);
  },
} satisfies import("vite").Plugin);

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  root: fileURLToPath(new URL("./src/lan/", import.meta.url)),
  publicDir: false,
  plugins: [fluentI18n(), react(), lanRadarMaps()],
  worker: {
    format: "es",
    plugins: () => [lanRadarMaps()],
    rolldownOptions: {
      output: { entryFileNames: `${gameAssets}/radar-worker-[hash].js` },
    },
  },
  build: {
    outDir: fileURLToPath(new URL("./dist/lan-console/", import.meta.url)),
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
  },
});
// love u,thank u.
