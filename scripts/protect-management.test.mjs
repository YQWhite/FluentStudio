import test from "node:test";
import assert from "node:assert/strict";
import { selectManagementResources } from "./protect-management.mjs";

function fixture() {
  return {
    "index.html": { isEntry: true, file: "assets/main.js", imports: ["shared"], dynamicImports: ["src/components/Studio.tsx", "src/components/Overlay.tsx"], css: ["assets/base.css"] },
    shared: { file: "assets/shared.js" },
    "src/components/Studio.tsx": { src: "src/components/Studio.tsx", file: "assets/studio.js", imports: ["shared"], dynamicImports: ["panel"], css: ["assets/studio.css"] },
    panel: { file: "assets/panel.js", imports: ["shared"], assets: ["assets/panel-icon.svg"] },
    "src/components/Overlay.tsx": { src: "src/components/Overlay.tsx", file: "assets/overlay.js", imports: ["shared"], css: ["assets/overlay.css"], assets: ["assets/radar-worker.js"] },
  };
}
const paths = ["index.html", "assets/main.js", "assets/shared.js", "assets/base.css", "assets/studio.js", "assets/studio.css", "assets/panel.js", "assets/panel-icon.svg", "assets/overlay.js", "assets/overlay.css", "assets/radar-worker.js", "icon.svg", "assets/font.css"];

test("resident graph includes nested management panels and shared resources but excludes unique HUD code and workers", () => {
  const graph = selectManagementResources(fixture(), paths, ["icon.svg", "assets/font.css"]);
  assert.ok(graph.files.includes("assets/panel.js"));
  assert.ok(graph.files.includes("assets/panel-icon.svg"));
  assert.ok(graph.files.includes("assets/shared.js"));
  assert.ok(graph.files.includes("assets/font.css"));
  assert.deepEqual(graph.cloudOnly, ["assets/overlay.css", "assets/overlay.js", "assets/radar-worker.js"]);
});

test("a management import of the protected Overlay refuses to embed the HUD graph", () => {
  const manifest = fixture();
  manifest.panel.imports.push("src/components/Overlay.tsx");
  assert.throws(() => selectManagementResources(manifest, paths, []), /transitively imports the protected Overlay/);
});

test("the independent Observer recorder opens from the resident UI while broadcast output is stopped", () => {
  const manifest = fixture();
  const recorder = 'src/observer/components/ProgramOutput.tsx';
  manifest['index.html'].dynamicImports.push(recorder);
  manifest[recorder] = { src: recorder, file: 'assets/recorder.js', css: ['assets/recorder.css'] };
  const graph = selectManagementResources(manifest, [...paths, 'assets/recorder.js', 'assets/recorder.css'], []);
  assert.ok(graph.files.includes('assets/recorder.js'));
  assert.ok(graph.files.includes('assets/recorder.css'));
  assert.ok(graph.cloudOnlyCode.includes('assets/overlay.js'));
});

test("missing management assets fail the build rather than silently creating a broken resident UI", () => {
  assert.throws(() => selectManagementResources(fixture(), paths.filter((file) => file !== "assets/panel-icon.svg"), []), /dependency is missing/);
});
