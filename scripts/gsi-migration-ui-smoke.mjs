import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const pagePath = '/__gsi-migration.html';
const entryPath = '/__gsi-migration.js';
const entry = path.resolve('src', '__gsi-migration.js').replaceAll('\\', '/');
const vite = await createServer({
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'error',
  plugins: [{
    name: 'gsi-migration-fixture',
    configureServer(server) {
      server.middlewares.use(pagePath, (_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(`<!doctype html><div id="root"></div><script type="module" src="${entryPath}"></script>`);
      });
    },
    resolveId(id) { if (id === entryPath) return entry; },
    load(id) {
      if (id === entry) return `
        import { createElement, Fragment } from 'react';
        import { createRoot } from 'react-dom/client';
        import { GsiInstallPrompt, GsiInstallationPanel } from './components/GsiInstallPrompt';
        const replay = location.search === '?replay';
        createRoot(document.querySelector('#root')).render(createElement(Fragment, null,
          createElement(GsiInstallationPanel, { replay }), createElement(GsiInstallPrompt, { replay })));
      `;
    },
  }],
});

let browser;
try {
  await vite.listen();
  browser = await chromium.launch();
  for (const replay of [false, true]) {
    const page = await browser.newPage();
    await page.addInitScript((replay) => {
      const gsiName = replay ? 'gamestate_integration_fluent_replay.cfg' : 'gamestate_integration_fluent.cfg';
      const candidate = (installed) => ({
        id: 'existing-install', installDir: 'D:/Steam/CS2', cfgDir: 'D:/Steam/CS2/game/csgo/cfg',
        writable: true, sources: [], status: installed ? 'installed' : 'stale',
        files: [[gsiName, 'installed'], ['cinematic.cfg', 'stale'], ['fluent_broadcast.cfg', 'missing'], ['fluent_events.mjs', 'missing']]
          .map(([name, status]) => ({ name, status: installed ? 'installed' : status })),
      });
      const scan = (installed) => {
        const target = candidate(installed);
        return { supported: true, status: target.status, promptRequired: !installed, selectedId: target.id, candidates: [target], issues: [], scannedAt: Date.now() };
      };
      window.desktop = {
        async invoke(action, payload) {
          if (action === 'gsi-scan') return scan(localStorage.getItem('fixture-installed') === 'yes');
          if (action === 'gsi-install' && payload.candidateId === 'existing-install') {
            localStorage.setItem('fixture-installed', 'yes');
            return { changed: true, scan: scan(true), backups: [{ name: 'cinematic.cfg', path: 'cinematic.cfg.bak' }] };
          }
          throw new Error('Unexpected GSI action: ' + action);
        },
      };
    }, replay);
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}${pagePath}${replay ? '?replay' : ''}`);
    const prompt = page.getByRole('dialog', { name: '需要更新 CS2 配置' });
    assert.match(await prompt.getByRole('listitem').filter({ hasText: 'cinematic.cfg' }).innerText(), /需要更新/);
    assert.match(await prompt.getByRole('listitem').filter({ hasText: 'fluent_events.mjs' }).innerText(), /尚未安装/);
    await prompt.getByRole('button', { name: '稍后配置' }).click();
    await page.reload();
    await page.getByRole('button', { name: '更新 CS2 配置' }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, 'Deferring the migration survives reload');
    await page.getByRole('button', { name: '更新 CS2 配置' }).click();
    await page.getByText('原 cinematic.cfg', { exact: false }).waitFor();
    await page.reload();
    await page.getByText('当前程序的 GSI 配置已安装').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.close();
  }
  console.log('Main and replay GSI migration prompts passed');
} finally {
  await browser?.close();
  await vite.close();
}
