import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const destination = path.resolve(root, '..', '品牌素材');
fs.mkdirSync(destination, { recursive: true });
const variants = [
  { suffix: '浅色', text: '#131a17', label: '用于白色、浅色背景' },
  { suffix: '深色', text: '#f6f8f5', label: '用于深色背景' },
];
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 440, height: 100 }, deviceScaleFactor: 2 });
  for (const variant of variants) {
    // The lightning geometry and lime colour are identical to public/icon.svg.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="100" viewBox="0 0 440 100" role="img" aria-label="FluentStudio"><g transform="translate(4 10) scale(1.25)"><rect width="64" height="64" rx="15" fill="#dfff00"/><path d="M19 15h31L28 37h17L14 55l9-25h-9z" fill="#111411"/></g><text x="108" y="68" fill="${variant.text}" font-family="Segoe UI,Arial,sans-serif" font-size="53" font-weight="650" letter-spacing="-1.6">FluentStudio</text></svg>`;
    const filename = `FluentStudio横向-${variant.suffix}`;
    fs.writeFileSync(path.join(destination, filename + '.svg'), svg);
    await page.setContent(`<html><body style="margin:0;background:transparent"><img width="440" height="100" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.locator('img').screenshot({ path: path.join(destination, filename + '.png'), omitBackground: true });
  }
  fs.writeFileSync(path.join(destination, '使用说明.txt'), 'FluentStudio 横向品牌标识\n\n左侧为应用原有闪电标志，右侧为 FluentStudio。\n\n浅色：深色文字，用于白色、浅色背景。\n深色：浅色文字，用于深色背景。\nSVG：440 × 100，透明背景，可无损缩放。\nPNG：880 × 200，透明背景，2 倍清晰度。\n\n邮件使用深色版本的内嵌 PNG，不依赖外部图片服务器。\n');
  const templatePath = path.join(root, 'cloud', 'email-template.mjs');
  if (fs.existsSync(templatePath)) {
    const png = fs.readFileSync(path.join(destination, 'FluentStudio横向-深色.png')).toString('base64');
    const source = fs.readFileSync(templatePath, 'utf8');
    if (!/const BRAND_IMAGE_BASE64 = '[^']*';/.test(source)) throw new Error('Email brand image placeholder is missing');
    fs.writeFileSync(templatePath, source.replace(/const BRAND_IMAGE_BASE64 = '[^']*';/, `const BRAND_IMAGE_BASE64 = '${png}';`));
  }
  console.log(JSON.stringify({ directory: destination, files: variants.flatMap((item) => ['svg', 'png'].map((type) => `FluentStudio横向-${item.suffix}.${type}`)) }));
} finally { await browser.close(); }
