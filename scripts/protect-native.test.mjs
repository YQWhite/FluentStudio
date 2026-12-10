import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
test('native CommonJS CSS validator bundles its grammar without import.meta or runtime package reads', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-native-css-'));
  try {
    const filename = path.join(directory, 'validator.cjs');
    const result = await build({ absWorkingDir: root, entryPoints: ['shared/canvas-node-css.mjs'], outfile: filename, bundle: true, platform: 'node', format: 'cjs', alias: { 'css-tree': require.resolve('css-tree') }, metafile: true, logLevel: 'silent' });
    assert.ok(Object.keys(result.metafile.inputs).some((name) => name.includes('mdn-data/css/properties.json')), 'MDN grammar must be statically bundled');
    const native = require(filename);
    assert.equal(native.validateNodeCss('color:red;font-size:24px'), 'color:red;font-size:24px');
    assert.match(native.compileNodeCss('focus.name', 'font-size:24px'), /font-size:24px!important/);
    assert.throws(() => native.validateNodeCss('background:url(https://external.example/x.png)'));
  } finally {
    const relative = path.relative(os.tmpdir(), directory);
    assert.ok(relative.startsWith('fluent-native-css-') && !relative.includes(path.sep));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
