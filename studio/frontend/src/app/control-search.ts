import { toast } from 'sonner';
import sourceEntries from 'virtual:fluent-control-search';
import { getLocale, t } from '../i18n/runtime';
import { navigation, pageById } from './navigation';
import type { Settings } from '../types';
import type { Tab } from '../studio/types';
import type { ControlSearchEntry, SearchSection, SearchTarget } from './search-types';

export const normalizedSearchText = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s·/→（）()\-_]+/g, '');
const displayed = (entry: ControlSearchEntry) => [pageById(entry.page)?.label || '', ...entry.tabs.map(tab => tab.label), ...entry.groups];
export const searchPath = (entry: ControlSearchEntry) => [...new Set(displayed(entry))].map(value => t(value)).join(' → ');
const pageEntries: ControlSearchEntry[] = navigation.map(page => ({ id: `page:${page.id}`, page: page.id, name: page.label, tabs: [], groups: [], kind: 'page', targets: [], options: [], reveals: [] }));
const sections = new Map<string, ControlSearchEntry>();
const runtimeEntries = new Map<string, ControlSearchEntry>();
for (const entry of sourceEntries) entry.tabs.forEach((tab, index) => {
  const id = `section:${entry.page}:${entry.tabs.slice(0, index + 1).map(item => item.id).join(':')}`;
  sections.set(id, { id, page: entry.page, name: tab.label, tabs: entry.tabs.slice(0, index + 1), groups: [], kind: 'section', targets: [], options: [], reveals: [] });
});

function collectVisibleEntries() {
  const page = location.hash.replace(/^#\/?/, '').split('?')[0] as Tab;
  const root = document.querySelector('.nx-main .nx-panel-content');
  if (!root || !pageById(page)) return;
  for (const element of root.querySelectorAll<HTMLElement>('input[data-search-id],select[data-search-id],textarea[data-search-id],button[data-search-id],[role="switch"][data-search-id]')) {
    if (!rendered(element) || element.matches('input[type="hidden"],input[type="file"]')) continue;
    const name = controlName(element).replace(/\s+/g, ' ').trim();
    if (!name || name.length > 130) continue;
    const tabs: SearchSection[] = [];
    for (let parent = element.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (!parent.matches('.nx-tab-content')) continue;
      const list = parent.closest('.nx-section-tabs')?.querySelector(':scope > .nx-tab-list');
      const tab = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (tab?.dataset.sectionId) tabs.unshift({ id: tab.dataset.sectionId, label: tab.getAttribute('aria-label') || '', list: list?.getAttribute('aria-label') || '' });
    }
    const source = element.dataset.searchId!;
    const known = sourceEntries.filter(entry => entry.page === page && entry.targets.some(target => target.source === source));
    const match = known.find(entry => normalizedSearchText(t(entry.name)) === normalizedSearchText(name) && entry.tabs.every(tab => tabs.some(active => active.id === tab.id)));
    const options = element instanceof HTMLSelectElement ? [...element.options].map(option => option.label).filter(Boolean) : [];
    if (match) {
      // Keep settings and private input values out of the index; only UI labels
      // and the currently available option labels are collected.
      runtimeEntries.set(match.id, { ...match, options: [...new Set([...match.options, ...options])] });
    } else if (!known.length) {
      const id = `runtime:${page}:${source}:${name}`;
      runtimeEntries.set(id, { id, page, tabs, groups: [], name, kind: element.matches('button') ? 'action' : 'control', targets: [{ source, name }], options, reveals: [] });
    }
  }
}

export function searchEntries(settings: Settings, collect = false): ControlSearchEntry[] {
  if (collect) collectVisibleEntries();
  const custom: ControlSearchEntry[] = (settings.studio?.fields || []).map(field => ({
    id: `field:${field.id}`, fieldId: field.id, page: field.section as Tab, name: field.label,
    tabs: field.section === 'match' ? [{ id: 'teams', label: '赛制与阵容', list: '比赛配置分区' }] : field.section === 'setup' ? [{ id: 'connection', label: '游戏与连接', list: '软件设置分区' }] : [], groups: [field.group].filter(Boolean), targets: [], options: field.options?.map(option => option.label) || (field.type === 'toggle' ? ['开启', '关闭'] : []), reveals: [], kind: 'control',
  }));
  const entries = new Map([...pageEntries, ...sections.values(), ...sourceEntries, ...runtimeEntries.values(), ...custom].map(entry => [entry.id, entry]));
  return [...entries.values()];
}

export function filterSearchEntries(entries: ControlSearchEntry[], query: string) {
  const tokens = query.trim().split(/\s+/).map(normalizedSearchText).filter(Boolean);
  if (!tokens.length) { const pages = entries.filter(entry => entry.kind === 'page'); return { results: pages, count: pages.length }; }
  const results: { entry: ControlSearchEntry; score: number }[] = [];
  for (const entry of entries) {
    const name = normalizedSearchText(`${entry.name} ${t(entry.name)}`);
    const path = normalizedSearchText(searchPath(entry));
    const aliases = entry.kind === 'page' ? normalizedSearchText(pageById(entry.page)?.keywords || '') : '';
    const candidates = [entry, ...entry.options.map(option => ({ ...entry, id: entry.id + ':option:' + option, kind: 'option' as const, option }))];
    for (const candidate of candidates) {
      const option = normalizedSearchText(`${candidate.option || ''} ${candidate.option ? t(candidate.option) : ''}`);
      if (!tokens.every(token => name.includes(token) || path.includes(token) || option.includes(token) || aliases.includes(token))) continue;
      const score = tokens.reduce((score, token) => score + (name === token ? 120 : name.startsWith(token) ? 80 : name.includes(token) ? 60 : option.includes(token) ? 75 : 10), 0) + (candidate.kind === 'page' ? 4 : candidate.kind === 'option' ? -5 : 0);
      if (candidate.option && !tokens.some(token => option.includes(token))) continue;
      results.push({ entry: candidate, score });
    }
  }
  results.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name, getLocale()));
  return { results: results.slice(0, 100).map(result => result.entry), count: results.length };
}

function rendered(element: Element) {
  return !element.closest('[hidden]') && element.getClientRects().length > 0 && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
}
function controlName(element: Element) {
  const input = element as HTMLInputElement;
  return element.getAttribute('aria-label') || element.getAttribute('title') || input.labels?.[0]?.textContent || element.textContent || '';
}
function locate(root: Element, target: SearchTarget, groups: string[] = []) {
  const items = [...root.querySelectorAll<HTMLElement>('[data-search-id]')].filter(element => element.dataset.searchId === target.source && !element.closest('[hidden]'));
  const groupScore = (element: HTMLElement) => groups.reduce((score, group) => {
    const name = normalizedSearchText(t(group));
    for (let parent: HTMLElement | null = element.parentElement; parent && parent !== root; parent = parent.parentElement) {
      const title = parent.getAttribute('aria-label') || parent.querySelector(':scope > .card-heading h3, :scope > .nx-surface-heading h2, :scope > .client-theme-heading span')?.textContent || '';
      if (normalizedSearchText(title) === name) return score + 1;
    }
    return score;
  }, 0);
  items.sort((a, b) => groupScore(b) - groupScore(a));
  const exact = items.find(element => normalizedSearchText(controlName(element)) === normalizedSearchText(t(target.name)));
  return exact || items.find(rendered) || items[0];
}
function openDetails(element: HTMLElement) {
  for (let parent: HTMLElement | null = element.parentElement; parent; parent = parent.parentElement) if (parent instanceof HTMLDetailsElement) parent.open = true;
}
let revision = 0;
let highlighted: HTMLElement | null = null;
function highlight(element: HTMLElement) {
  highlighted?.removeAttribute('data-search-highlight');
  highlighted = element;
  element.dataset.searchHighlight = 'true';
  openDetails(element);
  element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  if (!element.matches('input,select,textarea,button,[tabindex]')) element.tabIndex = -1;
  if (!element.matches(':disabled,input[type="file"]')) element.focus({ preventScroll: true });
  window.setTimeout(() => { if (highlighted === element) { element.removeAttribute('data-search-highlight'); highlighted = null; } }, 2600);
}

export function jumpToSearchEntry(entry: ControlSearchEntry, navigate: (tab: Tab) => void) {
  const request = ++revision;
  const previousPage = location.hash.split('?')[0];
  navigate(entry.page);
  if (location.hash.split('?')[0] !== `#/${entry.page}` && previousPage !== `#/${entry.page}`) return;
  let tabIndex = 0, lastClick = 0, finished = false, timer: ReturnType<typeof setInterval>;
  const opened = new Set<string>();
  const started = performance.now();
  function finish() { finished = true; clearInterval(timer); }
  function step() {
    if (finished || request !== revision || location.hash.split('?')[0] !== `#/${entry.page}`) { finish(); return; }
    if (performance.now() - started > 5000) {
      toast.info('已打开所在页面，当前状态下未显示此控件。', { description: entry.groups.join(' → ') || entry.name });
      finish(); return;
    }
    const root = document.querySelector('.nx-main .nx-panel-content');
    if (!root) return;
    const searchRoot = root.closest('.nx-app') || root;
    while (tabIndex < entry.tabs.length) {
      const tab = entry.tabs[tabIndex];
      const list = [...root.querySelectorAll('[role="tablist"]')].find(element => rendered(element) && element.getAttribute('aria-label') === t(tab.list));
      const trigger = [...(list?.querySelectorAll<HTMLButtonElement>('[role="tab"]') || [])].find(element => element.dataset.sectionId === tab.id);
      if (!trigger) break;
      if (trigger.getAttribute('aria-selected') !== 'true') {
        if (performance.now() - lastClick < 150) return;
        if (trigger.disabled) break;
        trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        trigger.click(); lastClick = performance.now(); return;
      }
      tabIndex++;
    }
    if (tabIndex < entry.tabs.length) {
      if (performance.now() - started < 4500) return;
    } else {
      if (entry.kind === 'page') { document.querySelector<HTMLElement>('.nx-main')?.focus({ preventScroll: true }); finish(); return; }
      if (entry.kind === 'section') {
        const active = [...root.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter(rendered).at(-1);
        if (active) { highlight(active); finish(); return; }
      }
      for (const reveal of entry.reveals) {
        if (opened.has(reveal.source)) continue;
        if (reveal.state === 'preflight' && searchRoot.querySelector('.nx-preflight-popover[data-state="open"]')) { opened.add(reveal.source); continue; }
        const button = locate(searchRoot, reveal);
        if (button && rendered(button) && !button.matches(':disabled')) { button.click(); opened.add(reveal.source); lastClick = performance.now(); return; }
      }
      let target = entry.fieldId ? root.querySelector<HTMLElement>(`[data-studio-field="${CSS.escape(entry.fieldId)}"]`) : entry.targets.map(target => locate(searchRoot, target, entry.groups)).find(Boolean);
      if (entry.name === '开播检查' && entry.reveals.some(reveal => reveal.state === 'preflight')) target = searchRoot.querySelector<HTMLElement>('.nx-preflight-heading h2') || target;
      if (!target) {
        const expected = normalizedSearchText(t(entry.name));
        target = [...root.querySelectorAll<HTMLElement>('input,select,textarea,button,[role="switch"],label,summary')].find(element => !element.closest('[hidden]') && normalizedSearchText(controlName(element)) === expected);
      }
      if (target) {
        openDetails(target);
        if (rendered(target)) {
          highlight(target); finish();
          if (entry.option) toast.info(`已定位：${entry.name} → ${entry.option}`);
          return;
        }
      }
      if (entry.page === 'canvas' && entry.sourceFile?.includes('CanvasEditor') && !opened.has('canvas-properties')) {
        if (!root.querySelector('.canvas-layer-row.selected')) {
          const layer = root.querySelector<HTMLButtonElement>('.canvas-layer-row:not(.unavailable) .canvas-layer-name') || root.querySelector<HTMLButtonElement>('.canvas-layer-name');
          if (layer) layer.click();
        }
        const properties = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === t('属性'));
        if (properties) { properties.click(); opened.add('canvas-properties'); return; }
      }
    }
  }
  timer = setInterval(step, 70);
  step();
}
