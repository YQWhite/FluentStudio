import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('main-screen cleanup waits for startup notices, retries failures, and remembers delete or keep', { timeout: 30000 }, async t => {
  if (!existsSync(chromium.executablePath())) return t.skip('Playwright Chromium is not installed');
  const built = await build({ absWorkingDir: path.resolve('.'), bundle: true, write: false, format: 'esm',
    jsx: 'automatic', outfile: 'cleanup.js', logLevel: 'silent',
    stdin: { resolveDir: path.resolve('.'), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { useState } from 'react';
      import Cleanup from './src/components/DefaultCameraCleanup';
      import { useModalSlot } from './src/state/modal-queue';
      function App() {
        const [startup, setStartup] = useState(true);
        const visible = useModalSlot('test-startup', startup, 0);
        return <><Cleanup onDone={message => document.body.dataset.result = message}/>
          {visible && <button onClick={() => setStartup(false)}>Close startup notice</button>}</>;
      }
      createRoot(document.getElementById('root')).render(<App/>);
    ` } });
  const assets = new Map(built.outputFiles.map(file => [path.basename(file.path), file.text]));
  const server = http.createServer((req, res) => {
    const name = req.url?.slice(1);
    res.setHeader('Content-Type', name?.endsWith('.js') ? 'text/javascript' : name?.endsWith('.css') ? 'text/css' : 'text/html');
    res.end(assets.get(name) || '<!doctype html><html><head><link rel="stylesheet" href="/cleanup.css"></head><body><div id="root"></div><script type="module" src="/cleanup.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  for (const choice of ['delete', 'keep']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    let available = true, fail = choice === 'delete', posts = 0;
    await page.route('**/api/camera-test-cleanup', async route => {
      if (route.request().method() === 'POST') {
        posts++;
        const body = route.request().postDataJSON();
        assert.equal(body.choice, choice);
        assert.equal(body.account, 'personal-user');
        if (fail) { fail = false; return route.fulfill({ status: 409, json: { error: 'Retry cleanup' } }); }
        available = false;
      }
      return route.fulfill({ json: { available, account: 'personal-user', version: 'test-version', count: 6,
        readOnly: false, removed: choice === 'delete' ? 6 : 0 } });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole('button', { name: 'Close startup notice' }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, 'startup notice owns the modal queue');
    await page.getByRole('button', { name: 'Close startup notice' }).click();
    const dialog = page.getByRole('dialog', { name: '是否删除默认测试运镜？' });
    await dialog.waitFor();
    assert.equal(await dialog.evaluate(element => element.open), true);
    assert.match(await dialog.textContent(), /12 个 Dust2/);
    assert.equal(posts, 0, 'rendering the prompt does not imply consent');
    const button = dialog.getByRole('button', { name: choice === 'delete' ? '删除默认测试运镜' : '保留，不再提示', exact: true });
    await button.click();
    if (choice === 'delete') {
      await page.getByRole('alert').filter({ hasText: 'Retry cleanup' }).waitFor();
      await button.click();
    }
    await dialog.waitFor({ state: 'detached' });
    assert.equal(posts, choice === 'delete' ? 2 : 1);
    await page.reload();
    await page.getByRole('button', { name: 'Close startup notice' }).click();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
