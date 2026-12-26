import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { packageLicenses } from '../scripts/package-licenses.mjs';
test('the local package preserves upstream notices for bundled UI and native service dependencies', () => {
  const { components, text } = packageLicenses(path.resolve('.'));
  for (const name of ['@base-ui/react', 'react', 'react-dom', 'sonner', 'motion', 'lucide-react', 'express', 'socket.io', 'radix-ui']) {
    const component = components.find(component => component.name === name); assert.ok(component, name); assert.ok(component.files.length, name + ' has upstream license text');
    assert.ok(text.includes(name + '@'));
  }
  assert.ok(text.includes('Permission is hereby granted'));
});
