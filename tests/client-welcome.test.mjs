import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createClientWelcome } = require('../electron/client-welcome.cjs');

test('theme welcome saves the selected mode and completes once after opening or skipping', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-welcome-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let welcome = createClientWelcome({ directory });
  assert.deepEqual(welcome.snapshot(), { campaign: 'client-holiday-2026-reopen', stage: 'appearance', mode: 'dark', choice: null });
  assert.throws(() => welcome.decide({ action: 'open-gift', mode: 'dark' }), /Choose an appearance first/);
  assert.deepEqual(welcome.decide({ action: 'choose-mode', mode: 'light' }), { campaign: 'client-holiday-2026-reopen', stage: 'gift', mode: 'light', choice: null });
  welcome = createClientWelcome({ directory });
  assert.equal(welcome.snapshot().mode, 'light');
  assert.deepEqual(welcome.decide({ action: 'open-gift', mode: 'light' }), { campaign: 'client-holiday-2026-reopen', stage: 'complete', mode: 'light', choice: 'opened' });
  assert.equal(createClientWelcome({ directory }).snapshot().stage, 'complete');
});

test('skipping the gift also completes the one-time campaign and rejects invalid modes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-welcome-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const welcome = createClientWelcome({ directory });
  assert.throws(() => welcome.decide({ action: 'choose-mode', mode: 'sepia' }), /Invalid welcome choice/);
  welcome.decide({ action: 'choose-mode', mode: 'dark' });
  assert.deepEqual(welcome.decide({ action: 'skip-gift', mode: 'dark' }), { campaign: 'client-holiday-2026-reopen', stage: 'complete', mode: 'dark', choice: 'skipped' });
  assert.equal(welcome.decide({ action: 'choose-mode', mode: 'light' }).mode, 'dark');
});

test('upgrading from the 2.11.6 welcome campaign reopens the gift in the saved light or dark mode', t => {
  for (const [mode, choice] of [['light', 'opened'], ['dark', 'skipped']]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-welcome-upgrade-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    fs.writeFileSync(path.join(directory, 'client-welcome.json'), JSON.stringify({
      campaign: 'client-theme-2026', mode, stage: 'complete', choice,
    }));
    const welcome = createClientWelcome({ directory });
    assert.deepEqual(welcome.snapshot(), { campaign: 'client-holiday-2026-reopen', stage: 'gift', mode, choice: null });
    assert.equal(welcome.decide({ action: 'open-gift', mode }).stage, 'complete');
    assert.equal(createClientWelcome({ directory }).snapshot().stage, 'complete', 'the repeated gift is still one-time');
  }
});
