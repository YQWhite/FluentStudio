import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/config-package.svg'), 'utf8');
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
  await page.setContent('<style>html,body{margin:0;background:transparent}svg{width:100%;height:100%;display:block}</style>' + source);
  const sizes = [16, 24, 32, 48, 64, 128, 256], images = [];
  for (const size of sizes) { await page.setViewportSize({ width: size, height: size }); images.push(await page.screenshot({ omitBackground: true })); }
  const header = Buffer.alloc(6 + sizes.length * 16); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  // ICO 目录项的宽高各占一字节，256 像素用 0 表示。图像偏移从文件起点累计。
  sizes.forEach((size, index) => {
    const at = 6 + index * 16; header[at] = header[at + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6); header.writeUInt32LE(images[index].length, at + 8); header.writeUInt32LE(offset, at + 12); offset += images[index].length;
  });
  fs.writeFileSync(path.join(root, 'public/config-package.ico'), Buffer.concat([header, ...images]));
  fs.mkdirSync(path.join(root, 'test-results/config-package-icon'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test-results/config-package-icon/256.png'), images.at(-1));
  console.log(JSON.stringify({ ok: true, sizes, bytes: offset }));
} finally { await browser.close(); }
