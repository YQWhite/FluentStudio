import { useLayoutEffect, type RefObject } from "react";
import { canvasAncestors, canvasCss, canvasDefaults, getCanvasCatalog, getCanvasDefaultZ, getCanvasNodeMap } from "../../shared/canvas-layout.mjs";
import { canvasLayerEffectiveOrder } from '../../shared/canvas-layer-order.mjs';
import { createCanvasLogicContext, resolveNodeVisibility, type CanvasNodeLogic } from '../../shared/canvas-logic.mjs';
import { resolveCanvasBinding, formatCanvasSettingValue, isCanvasAssetPath, type CanvasBinding } from "../../shared/canvas-elements.mjs";
import { settingsStore, matchStore, gsiStore, statusStore, connectionStore } from '../state/store';

type NodeConfiguration = { x?: number; y?: number; scale?: number; z?: number; deleted?: boolean; prefix?: string; suffix?: string; text?: string; typography?: Record<string, any>; asset?: string; css?: string; binding?: CanvasBinding; logic?: CanvasNodeLogic; frame?: {width:number;height:number;overflow:'visible'|'clip'|'ellipsis';wrap:boolean} };
export function useCanvasRuntime(host: RefObject<HTMLDivElement | null>, configuration: unknown) {
  useLayoutEffect(() => {
    const viewport = host.current, stage = viewport?.querySelector<HTMLElement>(".overlay-stage");
    if (!viewport || !stage) return;
    const config = (configuration || canvasDefaults) as { nodes: Record<string, NodeConfiguration>; elements?: any[]; groups?: { id: string; nodes: string[]; z?: number }[] };
    const canvasCatalog = getCanvasCatalog(config), canvasNodeMap = getCanvasNodeMap(config);
    const editor = location.pathname === '/preview' && new URLSearchParams(location.search).get('editor') === '1';
    const configured = Object.keys(config.nodes || {});
    const layerParents = new Set<string | null>();
    for (const id of configured) if (config.nodes[id].z !== undefined && canvasNodeMap[id]) layerParents.add(canvasNodeMap[id].parent);
    for (const group of config.groups || []) for (const id of group.nodes) if (canvasNodeMap[id]) layerParents.add(canvasNodeMap[id].parent);
    const effectivePriorities = new Map<string, number>();
    for (const parent of layerParents) {
      const order = canvasLayerEffectiveOrder(config, parent);
      order.forEach((id, index) => effectivePriorities.set(id, order.length - index));
    }
    // An unmodified live HUD has no editor observers, DOM scans or style writes.
    if (!editor && configured.length === 0 && !layerParents.size) return;
    const required = new Set([...configured, ...effectivePriorities.keys()].flatMap((id) => [id, ...canvasAncestors(id)]));
    const entries = editor ? canvasCatalog : canvasCatalog.filter((entry) => required.has(entry.id));
    const css = document.createElement("style"); css.dataset.canvasStyles = "true";
    const touched = new Set<HTMLElement>(), unclip = new Set<HTMLElement>();
    const fonts = new WeakMap<HTMLElement, { color: string; size: string; family: string; align: string }>();
    const originalInk = new Map<HTMLElement, { value: string; priority: string }>();
    const originalDisplay = new Map<HTMLElement, { value: string; priority: string }>();
    const replacementImages = new Map<HTMLImageElement, { original: string|null; originalSrcset: string|null; replacement: string }>();
    const hiddenImages = new Map<HTMLImageElement, {value:string;priority:string}>();
    const originalPriority = new Map<HTMLElement, { value: string; priority: string }>();
    const logicDisplays = new Map<HTMLElement, { value: string; priority: string }>();
    const pendingScales = new Map<HTMLElement, { value: string; priority: string }>();
    const geometryIds = new Set(configured.filter(id => {
      const item = config.nodes[id];
      return item.x || item.y || item.scale !== undefined;
    }).flatMap(id => [id, ...canvasAncestors(id)]));
    const observedGeometry = new Set<HTMLElement>();
    let pending = 0, layoutDirty = true;
    function schedule(layout = false) {
      layoutDirty ||= layout;
      if (!pending) pending = requestAnimationFrame(apply);
    }
    const resize = new ResizeObserver(() => schedule(true));
    resize.observe(stage);
    // 逻辑父层与 DOM 父层可能不同；只监听定位相关的节点及其实际布局容器。
    function observeGeometry(nodes: [string, HTMLElement][]) {
      const next = new Set<HTMLElement>();
      for (const [id, node] of nodes) {
        if (!geometryIds.has(id)) continue;
        let element: HTMLElement | null = node;
        while (element && element !== stage) { next.add(element); element = element.parentElement; }
      }
      for (const element of observedGeometry) if (!next.has(element)) { resize.unobserve(element); observedGeometry.delete(element); }
      for (const element of next) if (!observedGeometry.has(element)) { resize.observe(element); observedGeometry.add(element); }
    }
    function property(element: HTMLElement, name: string, value: string) {
      if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    }
    function attribute(element: HTMLElement, name: string, value: string | undefined) {
      if (value === undefined) { if (element.hasAttribute(name)) element.removeAttribute(name); }
      else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    }
    function imageVisibility(image: HTMLImageElement, hidden: boolean) {
      if(hidden){
        if(!hiddenImages.has(image))hiddenImages.set(image,{value:image.style.getPropertyValue('visibility'),priority:image.style.getPropertyPriority('visibility')});
        if(image.style.getPropertyValue('visibility')!=='hidden'||image.style.getPropertyPriority('visibility')!=='important')image.style.setProperty('visibility','hidden','important');
      }else{
        const original=hiddenImages.get(image);if(!original)return;
        if(original.value)image.style.setProperty('visibility',original.value,original.priority);else image.style.removeProperty('visibility');hiddenImages.delete(image);
      }
    }
    // 保留 React 重新渲染时写入的原图地址，清理覆盖时以最新源图为准。同步移除 srcset，确保浏览器展示替换图。
    function replaceImage(image: HTMLImageElement, replacement: string) {
      const source=image.getAttribute('src'),srcset=image.getAttribute('srcset');let tracked=replacementImages.get(image);
      if(!tracked){tracked={original:source,originalSrcset:srcset,replacement};replacementImages.set(image,tracked);}
      else{if(source!==tracked.replacement)tracked.original=source;if(srcset!==null)tracked.originalSrcset=srcset;tracked.replacement=replacement;}
      if(source!==replacement)image.setAttribute('src',replacement);
      if(srcset!==null)image.removeAttribute('srcset');
      imageVisibility(image,false);
    }
    // 测量恢复缩放前后的左上角偏移，并换算到父节点坐标，保持画布中的定位锚点。
    function settleScales() {
      const stageScale = stage!.getBoundingClientRect().width / 1920 || 1;
      for (const [element, inline] of pendingScales) {
        const before = element.getBoundingClientRect();
        if (inline.value) element.style.setProperty('scale', inline.value, inline.priority); else element.style.removeProperty('scale');
        const after = element.getBoundingClientRect();
        let parent = element.parentElement;
        while (parent && !parent.offsetWidth) parent = parent.parentElement;
        const bounds = parent?.getBoundingClientRect();
        const sx = parent && bounds ? bounds.width / parent.offsetWidth / stageScale || 1 : 1;
        const sy = parent && bounds && parent.offsetHeight ? bounds.height / parent.offsetHeight / stageScale || 1 : sx;
        property(element, '--canvas-anchor-x', `${(before.left - after.left) / stageScale / sx}px`);
        property(element, '--canvas-anchor-y', `${(before.top - after.top) / stageScale / sy}px`);
      }
      pendingScales.clear();
    }
    function customTypography() {
      for (const element of originalInk.keys()) {
        const inline = originalInk.get(element)!;
        if (inline.value) element.style.setProperty('color', inline.value, inline.priority); else element.style.removeProperty('color');
        element.removeAttribute('data-canvas-custom');
        const style = getComputedStyle(element);
        property(element, '--canvas-ink', style.color); property(element, '--canvas-font', style.fontSize);
        property(element, '--canvas-font-family', style.fontFamily); property(element, '--canvas-align', style.textAlign);
        attribute(element, 'data-canvas-custom', 'true');
        element.style.setProperty('color', 'transparent', 'important');
      }
    }
    // Scene transitions replace React nodes without remounting this effect. Restore and
    // release detached nodes immediately, so all iterable collections contain active DOM.
    function releaseDetached() {
      const inactive = (element: HTMLElement) => !stage!.contains(element);
      for (const element of touched) if (inactive(element)) {
        for (const name of ['data-canvas-prefix', 'data-canvas-suffix', 'data-canvas-custom', 'data-canvas-rendered', 'data-canvas-relative', 'data-canvas-transformable', 'data-canvas-priority', 'data-canvas-effective-z', 'data-canvas-asset']) element.removeAttribute(name);
        element.style.removeProperty('--canvas-anchor-x'); element.style.removeProperty('--canvas-anchor-y'); touched.delete(element);
      }
      for (const element of unclip) if (inactive(element)) { element.removeAttribute('data-canvas-unclip'); unclip.delete(element); }
      for (const [collection, property] of [[originalInk, 'color'], [originalDisplay, 'display'], [originalPriority, 'z-index'], [logicDisplays, 'display'], [pendingScales, 'scale']] as const) {
        for (const [element, original] of collection) if (inactive(element)) {
          if (original.value) element.style.setProperty(property, original.value, original.priority); else element.style.removeProperty(property);
          collection.delete(element);
        }
      }
      for (const [image, tracked] of replacementImages) if (inactive(image)) {
        if (image.getAttribute('src') === tracked.replacement) { if (tracked.original === null) image.removeAttribute('src'); else image.setAttribute('src', tracked.original); }
        if (!image.hasAttribute('srcset') && tracked.originalSrcset !== null) image.setAttribute('srcset', tracked.originalSrcset);
        replacementImages.delete(image);
      }
      for (const image of hiddenImages.keys()) if (inactive(image)) imageVisibility(image, false);
    }
    // 用当前状态计算画布规则并应用到本帧 DOM。后续数据更新与 DOM 变化合并到下一绘制帧执行。
    function apply() {
      pending = 0;
      releaseDetached();
      const measureLayout = layoutDirty;
      layoutDirty = false;
      const logicContext = createCanvasLogicContext({ settings: settingsStore.get(), match: matchStore.get(), gsi: gsiStore.get(), status: statusStore.get(), connected: connectionStore.get(), layer: new URLSearchParams(location.search).get('layer') || 'all' });
      const nodes = new Map<string, HTMLElement>();
      const instances: [string, HTMLElement][] = [];
      for (const entry of entries) {
        // Clutch layouts retain a card per player. The first may be hidden or on the opposite side.
        if (entry.id.startsWith('focus.')) {
          for (const element of stage!.querySelectorAll<HTMLElement>(entry.selector)) {
            attribute(element, 'data-ui-node', entry.id);
            if (!nodes.has(entry.id)) nodes.set(entry.id, element);
            instances.push([entry.id, element]);
          }
          continue;
        }
        const element = stage!.querySelector<HTMLElement>(entry.selector); if (!element) continue;
        attribute(element, 'data-ui-node', entry.id); nodes.set(entry.id, element);
        instances.push([entry.id, element]);
      }
      observeGeometry(instances);
      for (const [id, element] of instances) {
        const entry = canvasNodeMap[id], item = config.nodes?.[id];
        const effectiveZ = effectivePriorities.get(id);
        if (effectiveZ !== undefined) {
          touched.add(element);
          if (!originalPriority.has(element)) originalPriority.set(element, { value: element.style.getPropertyValue('z-index'), priority: element.style.getPropertyPriority('z-index') });
          if (getComputedStyle(element).position === 'static') attribute(element, 'data-canvas-relative', 'true');
          if (element.style.getPropertyValue('z-index') !== String(effectiveZ) || element.style.getPropertyPriority('z-index') !== 'important') element.style.setProperty('z-index', String(effectiveZ), 'important');
          attribute(element, 'data-canvas-priority', String(item?.z ?? getCanvasDefaultZ(id)));
          attribute(element, 'data-canvas-effective-z', String(effectiveZ));
        }
        if (!item) continue;
        touched.add(element);
        if (item.logic && !item.deleted) {
          const visible = resolveNodeVisibility(id, logicContext);
          if (!visible) {
            if (!logicDisplays.has(element)) logicDisplays.set(element, { value: element.style.getPropertyValue('display'), priority: element.style.getPropertyPriority('display') });
            element.style.setProperty('display', 'none', 'important');
          } else {
            const prior = logicDisplays.get(element);
            if (prior) { if (prior.value) element.style.setProperty('display', prior.value, prior.priority); else element.style.removeProperty('display'); logicDisplays.delete(element); }
          }
        }
        if (item.deleted) {
          if (!originalDisplay.has(element)) originalDisplay.set(element, { value: element.style.getPropertyValue('display'), priority: element.style.getPropertyPriority('display') });
          if (element.style.getPropertyValue('display') !== 'none' || element.style.getPropertyPriority('display') !== 'important') element.style.setProperty('display', 'none', 'important');
        }
        const localParent = entry.parent && id.startsWith('focus.') ? element.parentElement?.closest<HTMLElement>(canvasNodeMap[entry.parent].selector) : null;
        const parent = localParent || (entry.parent ? nodes.get(entry.parent) : stage) || stage!;
        property(element, '--canvas-parent-w', `${parent.offsetWidth || 1920}px`);
        property(element, '--canvas-parent-h', `${parent.offsetHeight || 1080}px`);
        if (item.z !== undefined && getComputedStyle(element).position === 'static') attribute(element, 'data-canvas-relative', 'true');
        if (item.x || item.y || item.scale !== undefined || item.frame?.overflow === 'visible') {
          if (getComputedStyle(element).display === 'inline') attribute(element, 'data-canvas-transformable', 'true');
          let ancestor = element.parentElement;
          while (ancestor && ancestor !== stage) { attribute(ancestor, 'data-canvas-unclip', 'true'); unclip.add(ancestor); ancestor = ancestor.parentElement; }
        }
        if (item.scale !== undefined && measureLayout) {
          pendingScales.set(element, { value: element.style.getPropertyValue('scale'), priority: element.style.getPropertyPriority('scale') });
          property(element, '--canvas-anchor-x', '0px'); property(element, '--canvas-anchor-y', '0px');
          element.style.setProperty('scale', '1', 'important');
        }
        const binding = item.binding ? resolveCanvasBinding(settingsStore.get(),item.binding) : undefined;
        const boundImage = !!item.binding && !entry.text;
        const asset = boundImage ? (binding?.type === 'image' && typeof binding.value === 'string' && isCanvasAssetPath(binding.value) ? binding.value : '') : item.asset;
        if (asset || boundImage) {
          const images = element instanceof HTMLImageElement ? [element] : [...element.querySelectorAll<HTMLImageElement>('img')];
          if (images.length) {
            for (const image of images) {
              if(asset)replaceImage(image,asset);else imageVisibility(image,true);
            }
          } else {
            attribute(element, 'data-canvas-asset', 'true'); property(element, '--canvas-asset', asset ? `url(${JSON.stringify(asset)})` : 'none');
          }
        }
        if (entry.text && (item.binding || item.text || item.prefix || item.suffix)) {
          let font = fonts.get(element);
          if (!font) {
            const original = getComputedStyle(element);
            font = { color: original.color, size: original.fontSize, family: original.fontFamily, align: original.textAlign };
            fonts.set(element, font);
          }
          property(element, '--canvas-ink', font.color); property(element, '--canvas-font', font.size);
          property(element, '--canvas-font-family', font.family); property(element, '--canvas-align', font.align);
          attribute(element, 'data-canvas-prefix', item.prefix || undefined);
          attribute(element, 'data-canvas-suffix', item.suffix || undefined);
          const override = !!item.binding || !!item.text;
          if (override && !originalInk.has(element)) originalInk.set(element, { value: element.style.getPropertyValue('color'), priority: element.style.getPropertyPriority('color') });
          attribute(element, 'data-canvas-custom', override ? 'true' : undefined);
          const text = item.binding ? formatCanvasSettingValue(binding?.value,item.text || '—') : item.text;
          attribute(element, 'data-canvas-rendered', override ? `${item.prefix || ''}${text}${item.suffix || ''}` : undefined);
        }
      }
      if (css.isConnected) { settleScales(); customTypography(); }
    }
    // Compute original typography before enabling optional custom text rules.
    apply(); css.textContent = canvasCss(config); viewport.append(css); settleScales(); customTypography();
    stage.dataset.canvasLayering = String(layerParents.size > 0);
    const mutations = new MutationObserver((records) => {
      // Changing a text-node's characters cannot change its parent-relative coordinate basis.
      if (records.some((record) => record.type === 'attributes' ? record.attributeName === 'srcset' ? (record.target as HTMLImageElement).hasAttribute('srcset') : replacementImages.get(record.target as HTMLImageElement)?.replacement !== (record.target as HTMLImageElement).getAttribute('src') : [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeType === Node.ELEMENT_NODE))) schedule(true);
    });
    mutations.observe(stage, { childList: true, subtree: true, ...(configured.some((id) => config.nodes[id].asset || config.nodes[id].binding) ? { attributes: true, attributeFilter: ['src','srcset'] } : {}) });
    // load 不冒泡，捕获图片完成事件；尺寸不变的替换图也需要校准缩放锚点。
    const imageLoaded = (event: Event) => { if (event.target instanceof HTMLImageElement) schedule(true); };
    stage.addEventListener('load', imageLoaded, true);
    stage.addEventListener('error', imageLoaded, true);
    const refresh = () => schedule();
    const subscriptions: (() => void)[] = [];
    if (configured.some(id => config.nodes[id].binding || config.nodes[id].logic)) subscriptions.push(settingsStore.subscribe(refresh));
    if (configured.some(id => config.nodes[id].logic)) subscriptions.push(matchStore.subscribe(refresh), gsiStore.subscribe(refresh), statusStore.subscribe(refresh), connectionStore.subscribe(refresh));
    return () => {
      cancelAnimationFrame(pending); mutations.disconnect(); resize.disconnect(); subscriptions.forEach(unsubscribe => unsubscribe()); css.remove();
      stage.removeEventListener('load', imageLoaded, true); stage.removeEventListener('error', imageLoaded, true);
      for (const element of touched) for (const name of ['data-canvas-prefix', 'data-canvas-suffix', 'data-canvas-custom', 'data-canvas-rendered', 'data-canvas-relative', 'data-canvas-transformable', 'data-canvas-priority', 'data-canvas-effective-z']) element.removeAttribute(name);
      for (const [element, priority] of originalPriority) { if (priority.value) element.style.setProperty('z-index', priority.value, priority.priority); else element.style.removeProperty('z-index'); }
      for (const [element, prior] of logicDisplays) { if (prior.value) element.style.setProperty('display', prior.value, prior.priority); else element.style.removeProperty('display'); }
      for (const element of touched) { element.style.removeProperty('--canvas-anchor-x'); element.style.removeProperty('--canvas-anchor-y'); }
      for (const [element, ink] of originalInk) { if (ink.value) element.style.setProperty('color', ink.value, ink.priority); else element.style.removeProperty('color'); }
      for (const [element, display] of originalDisplay) { if (display.value) element.style.setProperty('display', display.value, display.priority); else element.style.removeProperty('display'); }
      for (const [image, tracked] of replacementImages) {
        if (image.getAttribute('src') === tracked.replacement) { if(tracked.original===null)image.removeAttribute('src');else image.setAttribute('src',tracked.original); }
        if(!image.hasAttribute('srcset') && tracked.originalSrcset!==null)image.setAttribute('srcset',tracked.originalSrcset);
      }
      for(const image of hiddenImages.keys())imageVisibility(image,false);
      for (const element of touched) element.removeAttribute('data-canvas-asset');
      for (const element of unclip) element.removeAttribute('data-canvas-unclip');
      delete stage.dataset.canvasLayering;
    };
  }, [host, configuration]);
}
