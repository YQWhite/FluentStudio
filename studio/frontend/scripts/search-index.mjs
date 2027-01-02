import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const unknown = Symbol('dynamic');
const clean = value => typeof value === 'string' ? value.replace(/&(ge|le|amp|gt|lt|nbsp);/g, (_, entity) => ({ ge: '≥', le: '≤', amp: '&', gt: '>', lt: '<', nbsp: ' ' })[entity]).replace(/\s+/g, ' ').trim() : '';
const roots = {
  overview: ['src/app/pages/ControlRoom.tsx', 'ControlRoom'],
  observer: ['src/observer/ObserverWorkspace.tsx', 'ObserverWorkspace'],
  replay: ['src/studio/panels/ReplayControl.tsx', 'ReplayControl'],
  voice: ['src/studio/panels/VoiceCapture.tsx', 'VoiceCapture'],
  listenin: ['src/listen-in/CommunicationsPanel.tsx', 'CommunicationsPanel'],
  tournament: ['src/studio/panels/Tournaments.tsx', 'Tournaments'],
  match: ['src/app/pages/MatchPage.tsx', 'MatchPage'],
  canvas: ['src/studio/panels/CanvasEditor.tsx', 'CanvasEditor'],
  customize: ['src/studio/panels/Customization.tsx', 'Customization'],
  radar: ['src/studio/panels/RadarSettings.tsx', 'RadarSettings'],
  output: ['src/studio/panels/OutputSettings.tsx', 'OutputSettings'],
  setup: ['src/app/pages/SettingsPage.tsx', 'SettingsPage'],
  workspace: ['src/components/Account.tsx', 'WorkspaceSettings'],
};
const primitive = new Set(['input', 'Input', 'InputGroupInput', 'select', 'textarea', 'Textarea', 'InputGroupTextarea', 'button', 'Button', 'Toggle', 'SwitchControl', 'SliderControl', 'Switch.Root']);
export function searchSourceId(filename, node, source) {
  return path.relative(root, filename).replaceAll('\\', '/').replace(/[^a-zA-Z0-9]/g, '_') + '_' + node.getStart(source);
}
export function instrumentSearchTargets(code, filename) {
  if (!filename.endsWith('.tsx')) return null;
  const source = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits = [];
  function walk(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(source);
      if (primitive.has(name) || name === 'label' || name === 'details') {
        if (!node.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText(source) === 'data-search-id')) {
          edits.push({ at: node.tagName.end, text: ` data-search-id="${searchSourceId(filename, node, source)}"` });
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  if (!edits.length) return null;
  for (const edit of edits.sort((a, b) => b.at - a.at)) code = code.slice(0, edit.at) + edit.text + code.slice(edit.at);
  return code;
}

export function buildSearchIndex() {
  const modules = new Map(), entries = new Map();
  function resolve(from, specifier) {
    if (!specifier.startsWith('.')) return null;
    const target = path.resolve(path.dirname(from), specifier);
    return [target, ...['.tsx', '.ts', '.mjs', '.js', '/index.tsx'].map(suffix => target + suffix)].find(file => fs.existsSync(file) && fs.statSync(file).isFile()) || null;
  }
  function module(file) {
    if (modules.has(file)) return modules.get(file);
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const info = { file, source, imports: new Map(), constants: new Map(), functions: new Map(), reexports: new Map(), defaultName: '' };
    modules.set(file, info);
    for (const node of source.statements) {
      if (ts.isImportDeclaration(node) && node.importClause) {
        const target = resolve(file, node.moduleSpecifier.text);
        if (!target) continue;
        if (node.importClause.name) info.imports.set(node.importClause.name.text, { file: target, name: 'default' });
        const bindings = node.importClause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) info.imports.set(item.name.text, { file: target, name: item.propertyName?.text || item.name.text });
      }
      if (ts.isFunctionDeclaration(node) && node.name) {
        info.functions.set(node.name.text, node);
        if (node.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) info.defaultName = node.name.text;
      }
      if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) info.defaultName = node.expression.text;
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
        const target = resolve(file, node.moduleSpecifier.text);
        if (target) for (const element of node.exportClause.elements) info.reexports.set(element.name.text, { file: target, name: element.propertyName?.text || element.name.text });
      }
      if (ts.isVariableStatement(node)) for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        info.constants.set(declaration.name.text, declaration.initializer);
        if (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) info.functions.set(declaration.name.text, declaration.initializer);
      }
    }
    return info;
  }
  function bind(pattern, value, env) {
    if (ts.isIdentifier(pattern)) env[pattern.text] = value;
    else if (ts.isObjectBindingPattern(pattern)) for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        const excluded = pattern.elements.filter(item => !item.dotDotDotToken).map(item => item.propertyName?.getText() || item.name.getText());
        bind(element.name, value && value !== unknown ? Object.fromEntries(Object.entries(value).filter(([key]) => !excluded.includes(key))) : unknown, env);
        continue;
      }
      let item = value && value !== unknown ? value[element.propertyName?.getText() || element.name.getText()] : unknown;
      if (item === undefined || item === unknown) item = element.initializer ? evaluate(element.initializer, env) : unknown;
      bind(element.name, item, env);
    }
    else if (ts.isArrayBindingPattern(pattern)) pattern.elements.forEach((element, index) => { if (ts.isBindingElement(element)) bind(element.name, Array.isArray(value) ? value[index] : unknown, env); });
  }
  function evaluate(node, env, depth = 0) {
    if (!node || depth > 24) return unknown;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return evaluate(node.expression, env, depth + 1);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return { fn: node, env };
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return { jsx: node, env };
    if (ts.isIdentifier(node)) {
      if (Object.hasOwn(env, node.text)) return env[node.text];
      const info = env.$module;
      if (info.constants.has(node.text)) return evaluate(info.constants.get(node.text), { ...env, [node.text]: unknown }, depth + 1);
      const imported = info.imports.get(node.text);
      if (imported && !imported.file.endsWith('.css')) {
        const next = module(imported.file), constant = next.constants.get(imported.name);
        if (constant) return evaluate(constant, { $module: next }, depth + 1);
      }
      return unknown;
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const value = evaluate(node.operand, env, depth + 1);
      return value === unknown ? unknown : !value;
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(item => {
      if (!ts.isSpreadElement(item)) return [evaluate(item, env, depth + 1)];
      const value = evaluate(item.expression, env, depth + 1);
      return Array.isArray(value) ? value : [];
    });
    if (ts.isObjectLiteralExpression(node)) {
      const result = {};
      for (const item of node.properties) {
        if (ts.isPropertyAssignment(item)) result[item.name.getText(env.$module.source).replace(/^['"]|['"]$/g, '')] = evaluate(item.initializer, env, depth + 1);
        else if (ts.isShorthandPropertyAssignment(item)) result[item.name.text] = evaluate(item.name, env, depth + 1);
        else if (ts.isSpreadAssignment(item)) { const value = evaluate(item.expression, env, depth + 1); if (value && value !== unknown && typeof value === 'object') Object.assign(result, value); }
      }
      return result;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const value = evaluate(node.expression, env, depth + 1);
      return value && value !== unknown && Object.hasOwn(value, node.name.text) ? value[node.name.text] : unknown;
    }
    if (ts.isElementAccessExpression(node)) {
      const value = evaluate(node.expression, env, depth + 1), key = evaluate(node.argumentExpression, env, depth + 1);
      return value && value !== unknown && key !== unknown ? value[key] ?? unknown : unknown;
    }
    if (ts.isTemplateExpression(node)) {
      let value = node.head.text;
      for (const span of node.templateSpans) { const part = evaluate(span.expression, env, depth + 1); value += (part === unknown ? '' : String(part)) + span.literal.text; }
      return clean(value);
    }
    if (ts.isConditionalExpression(node)) {
      const condition = evaluate(node.condition, env, depth + 1);
      if (condition !== unknown) return evaluate(condition ? node.whenTrue : node.whenFalse, env, depth + 1);
      const first = evaluate(node.whenTrue, env, depth + 1), second = evaluate(node.whenFalse, env, depth + 1);
      return typeof first === 'string' && typeof second === 'string' ? first + ' / ' + second : unknown;
    }
    if (ts.isBinaryExpression(node)) {
      const left = evaluate(node.left, env, depth + 1), right = evaluate(node.right, env, depth + 1);
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken && left !== unknown && right !== unknown) return left + right;
      if ([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) return left !== unknown && left ? left : right;
    }
    if (ts.isCallExpression(node)) {
      const text = node.expression.getText(env.$module.source);
      const helper = ts.isIdentifier(node.expression) ? env[node.expression.text] : null;
      if (helper?.fn) {
        const next = { ...helper.env };
        helper.fn.parameters.forEach((parameter, index) => bind(parameter.name, evaluate(node.arguments[index] || parameter.initializer, env, depth + 1), next));
        const body = ts.isBlock(helper.fn.body) ? helper.fn.body.statements.find(ts.isReturnStatement)?.expression : helper.fn.body;
        return evaluate(body, next, depth + 1);
      }
      if (['Object.freeze', 'Object.seal'].includes(text)) return evaluate(node.arguments[0], env, depth + 1);
      if (['Object.entries', 'Object.keys', 'Object.values'].includes(text)) {
        const value = evaluate(node.arguments[0], env, depth + 1);
        if (value && value !== unknown && typeof value === 'object') return text === 'Object.entries' ? Object.entries(value) : text === 'Object.keys' ? Object.keys(value) : Object.values(value);
      }
      if (text === 'String') { const value = evaluate(node.arguments[0], env, depth + 1); return value === unknown ? '' : String(value); }
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'filter') return evaluate(node.expression.expression, env, depth + 1);
      if (ts.isPropertyAccessExpression(node.expression) && ['map', 'flatMap'].includes(node.expression.name.text)) {
        const values = evaluate(node.expression.expression, env, depth + 1), callback = node.arguments[0];
        if (Array.isArray(values) && callback && ts.isArrowFunction(callback)) return values.slice(0, 128).map((value, index) => {
          const child = { ...env }; if (callback.parameters[0]) bind(callback.parameters[0].name, value, child); if (callback.parameters[1]) bind(callback.parameters[1].name, index, child);
          if (ts.isBlock(callback.body)) for (const statement of callback.body.statements) if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) child[declaration.name.text] = evaluate(declaration.initializer, child, depth + 1);
          const body = ts.isBlock(callback.body) ? callback.body.statements.find(ts.isReturnStatement)?.expression : callback.body;
          return evaluate(body, child, depth + 1);
        });
      }
    }
    return unknown;
  }
  function attrs(opening, env) {
    const values = {}, nodes = {};
    for (const prop of opening.attributes.properties) if (ts.isJsxAttribute(prop)) {
      const key = prop.name.getText(env.$module.source);
      nodes[key] = prop.initializer && ts.isJsxExpression(prop.initializer) ? prop.initializer.expression : prop.initializer;
      values[key] = prop.initializer ? ts.isJsxExpression(prop.initializer) ? evaluate(prop.initializer.expression, env) : prop.initializer.text : true;
    }
    return { values, nodes };
  }
  function textOf(node, env, skipOptions = true) {
    if (!node) return '';
    if (ts.isJsxText(node)) return clean(node.text);
    if (ts.isJsxExpression(node)) return valueText(evaluate(node.expression, env));
    if (ts.isJsxElement(node)) {
      const name = node.openingElement.tagName.getText(env.$module.source);
      if ((skipOptions && name === 'option') || ['input', 'select', 'textarea', 'button'].includes(name)) return '';
      if (skipOptions && ['small', 'output', 'b'].includes(name)) return '';
      return clean(node.children.map(child => textOf(child, env, skipOptions)).filter(Boolean).join(' '));
    }
    if (ts.isJsxFragment(node)) return clean(node.children.map(child => textOf(child, env, skipOptions)).filter(Boolean).join(' '));
    return '';
  }
  function valueText(value) {
    if (value?.jsx) return textOf(value.jsx, value.env);
    if (Array.isArray(value)) return clean(value.map(valueText).filter(Boolean).join(' '));
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  }
  function add(context, name, opening, env, options = [], kind = 'control') {
    name = clean(name);
    if (!name || name.length > 130 || /^[\d\s/.,%+−-]+$/.test(name)) return;
    const source = searchSourceId(env.$module.file, opening, env.$module.source);
    const key = [context.page, ...context.tabs.map(tab => tab.id), ...context.groups, name].join('|');
    const existing = entries.get(key);
    const result = existing || { id: key, page: context.page, tabs: context.tabs, groups: context.groups, name, kind, targets: [], options: [], reveals: context.reveals, sourceFile: path.relative(root, env.$module.file).replaceAll('\\', '/') };
    if (!result.targets.some(target => target.source === source)) result.targets.push({ source, name });
    for (const option of options.map(clean).filter(Boolean)) if (!result.options.includes(option)) result.options.push(option);
    entries.set(key, result);
  }
  function choices(node, env) {
    const values = [];
    function visit(item, scope) {
      if (ts.isJsxElement(item) && item.openingElement.tagName.getText(scope.$module.source) === 'option') {
        const label = clean(item.children.map(child => textOf(child, scope, false)).join(' '));
        if (label) values.push(label);
        return;
      }
      if (ts.isJsxExpression(item)) {
        const value = evaluate(item.expression, scope);
        const walk = next => { if (Array.isArray(next)) next.forEach(walk); else if (next?.jsx) visit(next.jsx, next.env); };
        walk(value);
      }
      ts.forEachChild(item, child => { if (!ts.isJsxExpression(item)) visit(child, scope); });
    }
    visit(node, env);
    return [...new Set(values)];
  }
  function component(info, name, props, context, stack) {
    if (!info || !info.file.endsWith('.tsx') || stack.length > 22) return;
    if (info.reexports.has(name)) { const target = info.reexports.get(name); component(module(target.file), target.name, props, context, [...stack, info.file]); return; }
    name = name === 'default' ? info.defaultName : name;
    const fn = info.functions.get(name);
    if (!fn || stack.includes(info.file + ':' + name)) return;
    const env = { $module: info, $states: new Map(), $openers: new Map() };
    if (fn.parameters[0]) bind(fn.parameters[0].name, props, env);
    function locals(node) {
      if (node !== fn.body && (ts.isFunctionLike(node) || ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const value = evaluate(node.initializer, env); if (value !== unknown) env[node.name.text] = value;
      }
      if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(info.source) === 'useState') {
        const [state, setter] = node.name.elements;
        if (state && setter && ts.isBindingElement(state) && ts.isBindingElement(setter)) env.$states.set(state.name.getText(info.source), setter.name.getText(info.source));
      }
      ts.forEachChild(node, locals);
    }
    if (fn.body) locals(fn.body);
    function openers(node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(info.source);
        if (['button', 'Button'].includes(tag)) {
          const { values, nodes } = attrs(node, env), handler = nodes.onClick;
          if (handler) {
            const calls = [], visit = child => { if (ts.isCallExpression(child)) calls.push(child); ts.forEachChild(child, visit); };
            visit(handler);
            if (calls.length && calls.every(call => /^set[A-Z]/.test(call.expression.getText(info.source)))) {
              for (const call of calls) {
                const state = [...env.$states].find(([, setter]) => setter === call.expression.getText(info.source))?.[0];
                const value = evaluate(call.arguments[0], env);
                const toggle = call.arguments[0] && ts.isPrefixUnaryExpression(call.arguments[0]) && call.arguments[0].operator === ts.SyntaxKind.ExclamationToken;
                if (state && (value === true || typeof value === 'string' || toggle)) {
                  const desired = toggle ? true : value, key = `${state}:${String(desired)}`;
                  if (!env.$openers.has(key)) env.$openers.set(key, { source: searchSourceId(info.file, node, info.source), name: clean(values['aria-label']), state, value: desired });
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, openers);
    }
    if (fn.body) openers(fn.body);
    walk(fn.body, env, { ...context, nav: {} }, [...stack, info.file + ':' + name]);
  }
  function branch(node, context, env, negative = false) {
    let condition = node;
    while (ts.isParenthesizedExpression(condition)) condition = condition.expression;
    if (ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return branch(condition.right, branch(condition.left, context, env), env);
    if (ts.isBinaryExpression(condition) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(condition.operatorToken.kind) && ts.isIdentifier(condition.left) && ts.isStringLiteral(condition.right)) {
      const tabs = context.nav[condition.left.text];
      const tab = tabs?.find(tab => negative ? tabs.length === 2 && tab.id !== condition.right.text : tab.id === condition.right.text);
      if (tab) return { ...context, tabs: [...context.tabs, tab] };
      const opener = !negative && env.$openers?.get(`${condition.left.text}:${condition.right.text}`);
      if (opener) return { ...context, reveals: [...context.reveals, opener] };
    }
    if (ts.isIdentifier(condition) && !negative) {
      const opener = [...(env.$openers?.values() || [])].find(item => item.state === condition.text);
      if (opener) return { ...context, reveals: [...context.reveals, opener] };
    }
    return context;
  }
  function walk(node, env, context, stack) {
    if (!node) return;
    if (ts.isJsxFragment(node)) { node.children.forEach(child => walk(child, env, context, stack)); return; }
    if (ts.isJsxExpression(node)) {
      const value = evaluate(node.expression, env);
      if (Array.isArray(value)) { for (const child of value) if (child?.jsx) walk(child.jsx, child.env, context, stack); return; }
      if (value?.jsx) { walk(value.jsx, value.env, context, stack); return; }
      walk(node.expression, env, context, stack); return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      const condition = evaluate(node.left, env);
      if (condition !== false) walk(node.right, env, branch(node.left, context, env), stack);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      const condition = evaluate(node.condition, env);
      if (typeof condition === 'boolean') walk(condition ? node.whenTrue : node.whenFalse, env, context, stack);
      else { walk(node.whenTrue, env, branch(node.condition, context, env), stack); walk(node.whenFalse, env, branch(node.condition, context, env, true), stack); }
      return;
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(env.$module.source), { values, nodes } = attrs(opening, env);
      const children = ts.isJsxElement(node) ? node.children : [];
      if (tag === 'SectionTabs' || tag === 'SubpageLayout') {
        const items = Array.isArray(values.items) ? values.items : [];
        const tabs = items.filter(item => typeof item?.id === 'string' && typeof item.label === 'string').map(item => ({ id: item.id, label: item.label, list: clean(values.label) }));
        if (tag === 'SectionTabs') {
          for (const [index, item] of items.entries()) if (item?.content?.jsx && tabs[index]) walk(item.content.jsx, item.content.env, { ...context, tabs: [...context.tabs, tabs[index]] }, stack);
        } else {
          const variable = nodes.value && ts.isIdentifier(nodes.value) ? nodes.value.text : '';
          const next = { ...context, nav: { ...context.nav, ...(variable ? { [variable]: tabs } : {}) } };
          const hasBranches = children.some(child => /\b(?:tab|kind)\s*===?\s*["']/.test(child.getText(env.$module.source)));
          if (!hasBranches && tabs.length) for (const tab of tabs) children.forEach(child => walk(child, env, { ...next, tabs: [...next.tabs, tab] }, stack));
          else children.forEach(child => walk(child, env, next, stack));
        }
        return;
      }
      let next = context;
      if ((['Card', 'Surface'].includes(tag) && typeof values.title === 'string') || (tag === 'section' && typeof values['aria-label'] === 'string')) next = { ...context, groups: [...context.groups, clean(values.title) || clean(values['aria-label'])] };
      if (tag === 'label') next = { ...context, label: clean(children.map(child => textOf(child, env)).filter(Boolean).join(' ')) };
      if (primitive.has(tag)) {
        let label = clean(values['aria-label']) || clean(values.label) || clean(context.label);
        if (!label && ['button', 'Button'].includes(tag)) label = clean(children.map(child => textOf(child, env, false)).filter(Boolean).join(' '));
        if (!label && typeof env.label === 'string') label = clean(env.label);
        const opts = tag === 'select' ? choices(node, env) : /Toggle|Switch/.test(tag) || values.type === 'checkbox' ? ['开启', '关闭'] : [];
        add(context, label, opening, env, opts, ['button', 'Button'].includes(tag) ? 'action' : 'control');
      }
      const imported = env.$module.imports.get(tag), local = env.$module.functions.has(tag);
      if (tag === 'PreflightPopover' && imported) {
        const info = module(imported.file);
        let trigger;
        function find(child) {
          if ((ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) && child.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(info.source) === 'className' && attribute.initializer?.text === 'nx-preflight-trigger')) trigger = child;
          ts.forEachChild(child, find);
        }
        find(info.source);
        if (trigger) next = { ...next, groups: [...next.groups, '开播检查'], reveals: [...next.reveals, { source: searchSourceId(info.file, trigger, info.source), name: '开播检查', state: 'preflight', value: true }] };
      }
      if (!['Card', 'Surface', 'Button', 'Input', 'Textarea', 'InputGroupInput', 'InputGroupTextarea', 'Toggle', 'SwitchControl', 'SliderControl', 'StudioPageSlots', 'ErrorBoundary'].includes(tag)) {
        if (imported) component(module(imported.file), imported.name, values, next, stack);
        else if (local) component(env.$module, tag, values, next, stack);
      }
      for (const key of ['action', 'children']) { const value = values[key]; if (value?.jsx) walk(value.jsx, value.env, next, stack); }
      children.forEach(child => walk(child, env, next, stack));
      return;
    }
    if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return;
    ts.forEachChild(node, child => walk(child, env, context, stack));
  }
  for (const [page, [file, name]] of Object.entries(roots)) component(module(path.join(root, file)), name, {}, { page, tabs: [], groups: [], reveals: [] }, []);
  const shell = module(path.join(root, 'src/app/StudioShell.tsx'));
  function shellActions(node) {
    if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(shell.source) === 'className' && attribute.initializer?.text === 'nx-overview-actions')) {
      walk(node, { $module: shell }, { page: 'overview', tabs: [], groups: ['快捷操作'], reveals: [], nav: {} }, []);
      return;
    }
    ts.forEachChild(node, shellActions);
  }
  shellActions(shell.source);
  return [...entries.values()];
}

export function controlSearchPlugin() {
  const virtual = '\0fluent-control-search';
  return {
    name: 'fluent-control-search', enforce: 'pre',
    resolveId(id) { if (id === 'virtual:fluent-control-search') return virtual; },
    load(id) { if (id === virtual) return `export default ${JSON.stringify(buildSearchIndex())};`; },
    handleHotUpdate(context) {
      if (!context.file.endsWith('.tsx') || !context.file.replaceAll('\\', '/').includes('/src/')) return;
      const module = context.server.moduleGraph.getModuleById(virtual);
      if (module) { context.server.moduleGraph.invalidateModule(module); return [...context.modules, module]; }
    },
    transform(code, id) {
      const filename = id.split('?')[0];
      if (!filename.startsWith(root.replaceAll('\\', '/') + '/src/') && !filename.startsWith(root + path.sep + 'src' + path.sep)) return;
      const result = instrumentSearchTargets(code, filename);
      if (result) return { code: result, map: null };
    },
  };
}
