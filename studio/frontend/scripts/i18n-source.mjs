import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const projectRoot = path.resolve(import.meta.dirname, '..');
const chinese = /[\u3400-\u9fff]/u;
const visibleAttributes = new Set(['label', 'title', 'subtitle', 'kicker', 'description', 'detail', 'hint', 'message', 'notice', 'placeholder', 'alt', 'aria-label', 'aria-description', 'aria-valuetext', 'en', 'heading', 'emptyText', 'helperText', 'success']);
const excluded = /(?:^|\/)(?:node_modules|locales|test-results|tests)(?:\/|$)|\/src\/i18n\/(?:runtime\.ts|message\.ts|virtual\.d\.ts)$|\.(?:test|d)\.[cm]?[jt]sx?$|\/shared\/(?:i18n|native-i18n|language-preferences)\./;
const labelModules = /\/shared\//;
export function sourceFiles(root = projectRoot) {
  const files = [];
  function walk(directory) {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const filename = path.join(directory, entry.name), normalized = filename.replaceAll('\\', '/');
      if (excluded.test(normalized)) continue;
      if (entry.isDirectory()) walk(filename);
      else if (/\.[cm]?[jt]sx?$/.test(filename)) files.push(filename);
    }
  }
  for (const directory of ['src', 'shared', 'electron', 'server']) walk(path.join(root, directory));
  return files;
}
const propertyName = node => ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : '';
function jsxText(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0', middot: '·', times: '×', ndash: '–', mdash: '—', hellip: '…', rarr: '→', larr: '←' };
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  let last = 0;
  lines.forEach((line, index) => { if (/\S/.test(line)) last = index; });
  return lines.map((line, index) => {
    let text = line.replace(/\t/g, ' ');
    if (index) text = text.replace(/^ +/, '');
    if (index < lines.length - 1) text = text.replace(/ +$/, '');
    return text ? text + (index !== last ? ' ' : '') : '';
  }).join('').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, entity) => entity[0] === '#' ? String.fromCodePoint(entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))) : entities[entity] ?? all);
}

// Instrument source literals, never rendered DOM text. Runtime player/feed values are untouched.
export function transformUiSource(code, filename, { native = false, collect = () => {}, rewrite = true } = {}) {
  const normalized = filename.replaceAll('\\', '/');
  if (excluded.test(normalized)) return null;
  const client = normalized.includes('/src/'), labels = labelModules.test(normalized) && !/\/shared\/model\./.test(normalized), desktop = normalized.includes('/electron/');
  const file = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true,
    /\.tsx$/.test(filename) ? ts.ScriptKind.TSX : /\.jsx$/.test(filename) ? ts.ScriptKind.JSX : /\.[cm]?js$/.test(filename) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  let count = 0;
  function forbiddenContext(node) {
    const parent = node.parent;
    if (!parent) return true;
    if (ts.isJsxText(node)) return false;
    if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) return true;
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent) || ts.isLiteralTypeNode(parent) || ts.isElementAccessExpression(parent) || ts.isTaggedTemplateExpression(parent)) return true;
    if (ts.isCallExpression(parent) && parent.arguments[0] === node && /^(?:JSON\.parse|require|fetch|api|request|import)$/.test(parent.expression.getText(file))) return true;
    if (ts.isJsxAttribute(parent)) return !visibleAttributes.has(propertyName(parent.name));
    // JSX expressions also occur inside className, key, URLs and SVG paths.
    // These are program values, not labels, even when they use template literals.
    for (let ancestor = parent, depth = 0; ancestor && depth++ < 6; ancestor = ancestor.parent) {
      if (ts.isPropertyAssignment(ancestor) && visibleAttributes.has(propertyName(ancestor.name))) break;
      if (ts.isJsxExpression(ancestor) && (ts.isJsxElement(ancestor.parent) || ts.isJsxFragment(ancestor.parent))) break;
      if (ts.isJsxAttribute(ancestor)) return !visibleAttributes.has(propertyName(ancestor.name));
      if (ts.isCallExpression(ancestor) || ts.isFunctionLike(ancestor) || ts.isStatement(ancestor)) break;
    }
    if (/^(?:[A-Za-z]:[\\/]|\.{0,2}[\\/]|https?:\/\/)/.test(node.text || '')) return true;
    if (/^[^\n]+\.(?:json|html|txt|exe|dll|cfg|cs|log|fluentconfig|fluentlayout)$/.test(node.text || '')) return true;
    return false;
  }
  function messageContext(node) {
    for (let parent = node.parent, depth = 0; parent && depth++ < 7; parent = parent.parent) {
      if (ts.isNewExpression(parent) && /(?:Error|CloudError|LanError)$/.test(parent.expression.getText(file))) return true;
      if (ts.isThrowStatement(parent)) return true;
      if (ts.isPropertyAssignment(parent) && ['error', 'message', 'label', 'title', 'detail', 'placeholder', 'hint', 'description', 'reason', 'note', 'statusText'].includes(propertyName(parent.name))) return true;
      if (ts.isVariableDeclaration(parent) && /(?:error|message|notice|reason|label)/i.test(parent.name.getText(file))) return true;
      if (ts.isCallExpression(parent) && /(?:showErrorBox|showMessageBox|showOpenDialog|showSaveDialog)$/.test(parent.expression.getText(file))) return true;
      if (ts.isStatement(parent)) break;
    }
    return false;
  }
  function eligible(node, text) {
    if (!text.trim() || forbiddenContext(node)) return false;
    if (ts.isJsxText(node)) return /[A-Za-z\u3400-\u9fff]/u.test(text);
    if (chinese.test(text)) return client || labels || messageContext(node);
    const parent = node.parent;
    return (client || labels || desktop) && (ts.isJsxAttribute(parent) && visibleAttributes.has(propertyName(parent.name)) ||
      ts.isPropertyAssignment(parent) && visibleAttributes.has(propertyName(parent.name)) ||
      ts.isJsxExpression(parent) || ts.isVariableDeclaration(parent) && /(?:label|title|caption|description|placeholder|heading|kicker|brand|message|notice|hint)/i.test(parent.name.getText(file))) && /[A-Za-z]/.test(text);
  }
  function record(node, message) {
    count++;
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    collect(message, { file: path.relative(projectRoot, filename).replaceAll('\\', '/'), line: line + 1 });
  }
  const result = ts.transform(file, [context => {
    const factory = context.factory;
    function call(message, parameters = []) {
      return factory.createCallExpression(factory.createIdentifier('__fluentText'), undefined, [factory.createStringLiteral(message), ...(parameters.length ? [factory.createObjectLiteralExpression(parameters.map((expression, index) => factory.createPropertyAssignment('p' + index, expression)))] : [])]);
    }
    function visit(node) {
      if (ts.isTemplateExpression(node)) {
        const message = node.head.text + node.templateSpans.map((span, index) => `{p${index}}` + span.literal.text).join('');
        if (eligible(node, message)) {
          record(node, message);
          const expressions = node.templateSpans.map(span => ts.visitNode(span.expression, visit));
          return rewrite ? call(message, expressions) : node;
        }
      }
      if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const message = ts.isJsxText(node) ? jsxText(node.text) : node.text;
        if (eligible(node, message)) {
          record(node, message);
          if (!rewrite) return node;
          const translated = call(message);
          return ts.isJsxText(node) || ts.isJsxAttribute(node.parent) ? factory.createJsxExpression(undefined, translated) : translated;
        }
      }
      return ts.visitEachChild(node, visit, context);
    }
    return source => ts.visitNode(source, visit);
  }]);
  try {
    if (!count || !rewrite) return null;
    const relativeNative = path.relative(path.dirname(filename), path.join(projectRoot, 'shared/native-i18n.cjs')).replaceAll('\\', '/');
    const nativeModule = relativeNative.startsWith('.') ? relativeNative : './' + relativeNative;
    const prefix = native ? (/\.mjs$/.test(filename) ? 'import { t as __fluentText } from ' + JSON.stringify(nativeModule) + ';\n' : 'const __fluentText = require(' + JSON.stringify(nativeModule) + ').t;\n')
      : 'import { t as __fluentText } from "' + path.join(projectRoot, 'src/i18n/runtime.ts').replaceAll('\\', '/') + '";\n';
    return prefix + ts.createPrinter({ newLine: ts.NewLineKind.LineFeed }).printFile(result.transformed[0]);
  } finally { result.dispose(); }
}
