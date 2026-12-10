import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { renderEmail, EMAIL_BRAND_CID } from '../cloud/email-template.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(root, '..', '品牌素材', '邮件预览');
fs.mkdirSync(output, { recursive: true });
const examples = [
  { name: '注册验证', subject: 'Fluent Studio 注册验证', text: '您的注册验证码是：123456\n\n10 分钟内有效，请勿透露给任何人。\n如果不是您本人操作，请忽略此邮件。' },
  { name: '兑换成功', subject: 'Fluent Studio 兑换成功', text: 'Fluent Crew，您好：\n\n兑换码 FLUENT-****-DEMO 已成功兑换。\n已增加 3600 秒使用时长。\n兑换时间：2026-11-15T12:00:00.000Z\n\n如果这不是您的操作，请立即重置密码。' },
  { name: '管理员验证', subject: 'Fluent Studio 管理员邮箱验证', text: '管理员初始化邮箱验证码：654321\n\n10 分钟内有效。请同时输入 Google Authenticator 动态验证码完成初始化。' },
];
const errors = [], screenshots = [];
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage(); page.on('pageerror', (error) => errors.push(error.message));
  for (const example of examples) {
    const message = renderEmail(example.subject, example.text);
    const preview = message.html.replace('cid:' + EMAIL_BRAND_CID, 'data:image/png;base64,' + message.attachments[0].content.toString('base64'));
    fs.writeFileSync(path.join(output, example.name + '.html'), preview);
    for (const width of [1000, 500, 375]) {
      await page.setViewportSize({ width, height: 1000 }); await page.setContent(preview); await page.evaluate(() => document.fonts.ready);
      await page.locator('img').evaluate((image) => image.decode());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, example.name + ' has horizontal overflow at ' + width);
      assert.equal(await page.locator('h1').innerText(), example.subject.replace('Fluent Studio ', ''));
      if (example.name !== '兑换成功') {
        const box = await page.locator('.verification-code').boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width);
        assert.ok(Number(await page.locator('.verification-code').evaluate((element) => parseFloat(getComputedStyle(element).fontSize))) >= 32);
      }
      const filename = `${example.name}-${width}px.png`;
      await page.screenshot({ path: path.join(output, filename), fullPage: true }); screenshots.push(filename);
    }
  }
  const unsafe = renderEmail('Fluent Studio <script>alert(1)</script>', '<img src=x onerror=alert(1)>\n\n' + '1234567890'.repeat(120));
  await page.setContent(unsafe.html.replace('cid:' + EMAIL_BRAND_CID, 'data:image/png;base64,' + unsafe.attachments[0].content.toString('base64')));
  assert.equal(await page.locator('script,iframe').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Long unbroken dynamic text must wrap on mobile');
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'preview-report.json'), JSON.stringify({ passed: true, widths: [1000, 500, 375], screenshots, errors }, null, 2));
  console.log(JSON.stringify({ passed: true, output, screenshots, errors }, null, 2));
} finally { await browser.close(); }
