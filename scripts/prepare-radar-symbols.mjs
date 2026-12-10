import fs from "node:fs";
const files = {
  bomb: "public/assets/logos/icon_c4_default.svg",
  smoke: "public/assets/logos/weapons/smokegrenade.svg",
  flashbang: "public/assets/logos/weapons/flashbang.svg",
  frag: "public/assets/logos/weapons/hegrenade.svg",
  molotov: "public/assets/logos/weapons/molotov.svg",
  incgrenade: "public/assets/logos/weapons/incgrenade.svg",
  decoy: "public/assets/logos/weapons/decoy.svg",
  tagrenade: "public/assets/logos/weapons/tagrenade.svg",
};
const symbols = {};
for (const [name, filename] of Object.entries(files)) {
  const svg = fs.readFileSync(filename, "utf8");
  if (/\btransform=/.test(svg))
    throw new Error(`${filename}: unhandled SVG transform`);
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1].split(/\s+/).map(Number);
  const paths = Array.from(
    svg.matchAll(/<path\b[^>]*\bd="([^"]+)"/g),
    (m) => m[1],
  );
  if (!viewBox || !paths.length) throw new Error(`Invalid symbol: ${filename}`);
  symbols[name] = { viewBox, paths };
}
fs.writeFileSync("shared/radar-glyphs.json", JSON.stringify(symbols));
