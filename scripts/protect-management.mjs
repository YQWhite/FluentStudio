// Select the resident control UI from Vite's module graph. HUD-only chunks and
// workers remain in the cloud publication and are never unlocked by a native key.
const normalize = (value) => String(value).replaceAll("\\", "/").replace(/^\/+/, "");
const staticAsset = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|json5?|css|txt)$/i;
const licenseAsset = /(?:^|\/)(?:LICENSE|COPYING|NOTICE)(?:\.[^/]*)?$/i;

export function selectManagementResources(manifest, resourcePaths, publicPaths) {
  const nodes = Object.entries(manifest);
  const entries = nodes.filter(([, node]) => node.isEntry);
  if (entries.length !== 1) throw new Error(`Expected one Vite application entry, found ${entries.length}`);
  const findModule = (source) => nodes.find(([key, node]) => normalize(node.src || key) === source)?.[0];
  const studio = findModule("src/components/Studio.tsx");
  const overlay = findModule("src/components/Overlay.tsx");
  const recorderHud = findModule("src/observer/components/ProgramOutput.tsx");
  if (!studio || !overlay) throw new Error("Vite must preserve separate Studio and Overlay dynamic entry modules");
  const selectedNodes = new Set();
  const selectedPaths = new Set(["index.html"]);
  // 先登记节点再递归，避免循环或共享依赖被重复遍历。跳过动态导入的选项仅用于入口本身。
  function visit(key, skipDynamic = false) {
    if (selectedNodes.has(key)) return;
    const node = manifest[key];
    if (!node) throw new Error(`Missing Vite dependency node: ${key}`);
    selectedNodes.add(key);
    if (node.file) selectedPaths.add(normalize(node.file));
    for (const asset of [...(node.css || []), ...(node.assets || [])]) selectedPaths.add(normalize(asset));
    for (const dependency of node.imports || []) visit(dependency);
    if (!skipDynamic) for (const dependency of node.dynamicImports || []) visit(dependency);
  }
  // Keep shared entry dependencies, but select only Studio from its dynamic branches.
  visit(entries[0][0], true);
  visit(studio);
  if (recorderHud) visit(recorderHud);
  if (selectedNodes.has(overlay)) throw new Error("Studio transitively imports the protected Overlay module; refuse to embed a HUD key");
  for (const asset of publicPaths) if (staticAsset.test(asset) || licenseAsset.test(asset)) selectedPaths.add(normalize(asset));
  const available = new Set(resourcePaths.map(normalize));
  for (const asset of selectedPaths) if (!available.has(asset)) throw new Error(`Resident UI dependency is missing from the production build: ${asset}`);
  const files = [...selectedPaths].sort();
  const cloudOnly = [...available].filter((asset) => !selectedPaths.has(asset)).sort();
  const cloudOnlyCode = cloudOnly.filter((asset) => /\.(?:js|mjs|wasm)$/i.test(asset));
  if (!cloudOnlyCode.includes(normalize(manifest[overlay].file))) throw new Error("Protected Overlay code was not excluded from the resident UI");
  return { files, nodes: [...selectedNodes].sort(), cloudOnly, cloudOnlyCode, entry: entries[0][0], studio, overlay };
}
