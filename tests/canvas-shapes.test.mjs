import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasShapeTypes, canvasShapeMetadata, canvasShapeGeometry, createCanvasElement, validateCanvasElement, validateCanvasShape, isCanvasShapeType } from '../shared/canvas-elements.mjs';
import { canvasDefaults, canvasCss, getCanvasCatalog, validateCanvas } from '../shared/canvas-layout.mjs';
import { defaults } from '../shared/model.mjs';
import { migrateSettings } from '../shared/settings-migrations.mjs';

test('five design shapes are canonical roots with editable metadata and do not change legacy defaults', () => {
  const original = createCanvasElement('text', { id: 'custom_legacy' });
  assert.equal(Object.hasOwn(original, 'shape'), false);
  assert.equal(Object.hasOwn(original, 'opacity'), false);
  assert.equal(canvasShapeGeometry(original), undefined);
  assert.equal(isCanvasShapeType('svg'), false);
  assert.equal(canvasCss(canvasDefaults), '');
  const elements = canvasShapeTypes.map((type, index) => createCanvasElement(type, { id: `custom_shape_${index}` }));
  const canvas = validateCanvas({ version: 1, nodes: {}, groups: [], elements });
  for (const element of elements) {
    assert.deepEqual(validateCanvasElement(element), element);
    assert.ok(element.shape);
    assert.equal(element.name, canvasShapeMetadata[element.type].label);
    const entry = getCanvasCatalog(canvas).find(entry => entry.id === element.id);
    assert.equal(entry.kind, 'shape'); assert.equal(entry.source, 'settings');
    assert.equal(entry.parent, null); assert.equal(entry.assetPolicy, 'none');
    assert.deepEqual(validateCanvas(canvas).elements.find(entry => entry.id === element.id), element);
  }
  assert.deepEqual(migrateSettings({ ...structuredClone(defaults), canvas }).settings.canvas, canvas);
});

test('line geometry has inset endpoints, safe dash patterns and all four directions', () => {
  for (const [direction, expected] of Object.entries({
    horizontal: [5, 50, 195, 50], vertical: [100, 5, 100, 95],
    'diagonal-down': [5, 5, 195, 95], 'diagonal-up': [5, 95, 195, 5],
  })) {
    const geometry = canvasShapeGeometry(createCanvasElement('line', { width: 200, height: 100, shape: { direction, strokeWidth: 10 } }));
    assert.equal(geometry.tag, 'line'); assert.equal(geometry.viewBox, '0 0 200 100');
    assert.deepEqual(['x1', 'y1', 'x2', 'y2'].map(key => geometry.attributes[key]), expected);
  }
  const dashed = canvasShapeGeometry(createCanvasElement('line', { shape: { lineStyle: 'dashed', strokeWidth: 5, lineCap: 'square' } }));
  assert.equal(dashed.attributes.strokeDasharray, '15 10'); assert.equal(dashed.attributes.strokeLinecap, 'square');
  const dotted = canvasShapeGeometry(createCanvasElement('line', { shape: { lineStyle: 'dotted', strokeWidth: 3 } }));
  assert.equal(dotted.attributes.strokeDasharray, '0 7.5'); assert.equal(dotted.attributes.strokeLinecap, 'round');
  const tiny = canvasShapeGeometry(createCanvasElement('line', { width: 1, height: 1, shape: { strokeWidth: 100 } }));
  assert.equal(tiny.attributes.strokeWidth, 1);
});

test('rectangles, ellipses and regular or clicked polygons generate bounded vector geometry', () => {
  const rectangle = canvasShapeGeometry(createCanvasElement('rectangle', { width: 200, height: 100, shape: { strokeWidth: 10, cornerRadius: 300, fill: '#ABCD' } }));
  assert.equal(rectangle.tag, 'rect'); assert.equal(rectangle.attributes.rx, 45); assert.equal(rectangle.attributes.fill, '#abcd');
  assert.equal(rectangle.attributes.width, 190); assert.equal(rectangle.attributes.height, 90);
  const ellipse = canvasShapeGeometry(createCanvasElement('ellipse', { width: 200, height: 100, shape: { strokeWidth: 10, stroke: 'transparent' } }));
  assert.equal(ellipse.tag, 'ellipse'); assert.equal(ellipse.attributes.rx, 95); assert.equal(ellipse.attributes.ry, 45); assert.equal(ellipse.attributes.stroke, 'none');
  for (const sides of [3, 6, 32]) {
    const polygon = canvasShapeGeometry(createCanvasElement('polygon', { shape: { sides, rotation: 17.5 } }));
    assert.equal(polygon.attributes.points.split(' ').length, sides);
    for (const value of polygon.attributes.points.matchAll(/[\d.]+/g)) assert.ok(Number(value[0]) <= 200);
  }
  const points = [{ x: 0, y: 100 }, { x: 50, y: 0 }, { x: 100, y: 100 }];
  const element = createCanvasElement('polygon', { width: 200, height: 100, shape: { strokeWidth: 10, points } });
  assert.equal(canvasShapeGeometry(element).attributes.points, '5,95 100,5 195,95');
  assert.deepEqual(element.shape.points, points);
  for (const rotation of [-360, -45, 90, 360]) {
    const rotated = canvasShapeGeometry(validateCanvasElement({ ...element, shape: { ...element.shape, rotation } }));
    for (const [x, y] of rotated.attributes.points.split(' ').map(point => point.split(',').map(Number))) {
      assert.ok(x >= 5 && x <= 195); assert.ok(y >= 5 && y <= 95);
    }
  }
});

test('Bezier paths are generated solely from eight bounded numeric coordinates', () => {
  const curve = createCanvasElement('curve', { width: 200, height: 100, opacity: 0.45, shape: {
    strokeWidth: 10, startX: 0, startY: 0, control1X: 25, control1Y: 100, control2X: 75, control2Y: 0, endX: 100, endY: 100,
  } });
  const geometry = canvasShapeGeometry(curve);
  assert.equal(geometry.tag, 'path'); assert.equal(geometry.attributes.d, 'M 5 5 C 52.5 95, 147.5 5, 195 95');
  assert.equal(geometry.attributes.fill, 'none'); assert.equal(curve.opacity, 0.45);
  assert.equal(validateCanvasElement({ ...curve, opacity: 0 }).opacity, 0);
  for (const bad of [NaN, Infinity, -1, 101, '50', null]) {
    assert.throws(() => validateCanvasElement({ ...curve, shape: { ...curve.shape, control1X: bad } }));
  }
});

test('shape schema rejects SVG markup, URLs, accessors, prototype keys and unbounded geometry', () => {
  const polygon = createCanvasElement('polygon');
  for (const shape of [
    { d: 'M0 0 L100 100' }, { svg: '<script>alert(1)</script>' }, { onload: 'alert(1)' }, { href: 'https://example.test/' },
    { stroke: 'url(https://example.test/pixel)' }, { fill: 'url(#something)' }, { fill: 'red' },
    { strokeWidth: -1 }, { strokeWidth: 101 }, { lineStyle: 'url(x)' }, { lineCap: 'arrow' },
    { sides: 2 }, { sides: 33 }, { sides: 3.2 }, { rotation: 361 },
    { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }, { points: Array(65).fill({ x: 1, y: 1 }) },
    { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: '2', y: 2 }] },
    { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2, script: 'x' }] },
    JSON.parse('{"__proto__":{"polluted":true}}'),
  ]) assert.throws(() => validateCanvasElement({ ...polygon, shape }), JSON.stringify(shape));
  let accessed = 0;
  const getter = Object.defineProperty({}, 'fill', { enumerable: true, get() { accessed++; return '#fff'; } });
  assert.throws(() => validateCanvasElement({ ...polygon, shape: getter }));
  const point = Object.defineProperty({ y: 0 }, 'x', { enumerable: true, get() { accessed++; return 0; } });
  assert.throws(() => validateCanvasElement({ ...polygon, shape: { points: [point, { x: 1, y: 1 }, { x: 2, y: 2 }] } }));
  assert.equal(accessed, 0);
  assert.throws(() => validateCanvasShape('rectangle', { direction: 'horizontal' }));
  assert.throws(() => createCanvasElement('text', { shape: {} }));
  for (const opacity of [-1, 1.01, NaN, '1']) assert.throws(() => validateCanvasElement({ ...polygon, opacity }));
  assert.equal({}.polluted, undefined);
});

test('future design types remain protected by existing read-only migration instead of being overwritten', () => {
  const source = structuredClone(defaults);
  source.canvas.elements = [{ id: 'custom_future', type: 'future-vector', shape: { future: 'untouched' } }];
  const before = JSON.stringify(source);
  const migrated = migrateSettings(source);
  assert.equal(migrated.readOnly, true);
  assert.equal(JSON.stringify(source), before);
  assert.ok(migrated.issues.some(issue => /只读/.test(issue.reason)));
});
