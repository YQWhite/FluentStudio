import { Input } from '@/components/ui/input';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Eye, EyeOff, FolderPlus, GripVertical, LockKeyhole, Maximize2, Mouse, MoveHorizontal, MoveVertical, RotateCcw, Save, Trash2, Undo2, Redo2, UnlockKeyhole, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { canvasAncestors, canvasDefaults, canvasKindLabels, canvasSourceLabels, canvasLocked, canvasDeleted, deleteCanvasSelection, restoreCanvasSelection, getCanvasCatalog, getCanvasNodeMap, canvasSelectionRoots as selectRoots, canvasResize, canvasSnap, validateCanvas } from "../../../shared/canvas-layout.mjs";
import { canvasShapeTypes, isCanvasShapeType, createCanvasElement, canvasElementBinding, resolveCanvasBinding } from "../../../shared/canvas-elements.mjs";
import { resolveCanvasPlayerImage } from "../../../shared/canvas-player-images.mjs";
import CanvasElementProperties, { CanvasBuiltinProperties } from "../CanvasElementProperties";
import CanvasCssEditor from "../CanvasCssEditor";
import CanvasTextFrameProperties from '../CanvasTextFrameProperties';
import CanvasLogicEditor from '../CanvasLogicEditor';
import MediaSettings from '../MediaSettings';
import CanvasLayouts, { type LayoutCollection, type WorkCopy } from '../CanvasLayouts';
import StudioFieldsEditor, { studioSectionNames, type StudioElementSource } from '../StudioFieldsEditor';
import StudioToolPanel, { useStudioToolMode } from '../StudioToolPanel';
import CanvasLayersTree from '../CanvasLayersTree';
import '../../styles/program-controls.css';
import { canvasLayerUnits, reorderCanvasLayers } from '../../../shared/canvas-layer-order.mjs';
import StudioFieldControl from '../StudioFieldControl';
import StudioPageSlots from '../StudioPageSlots';
import type { StudioSection } from '../../../shared/studio-fields.mjs';
import '../../styles/canvas-workbench.css';
import { applyStudioValues, getStudioValue, validateStudio, studioDefaults } from '../../../shared/studio-fields.mjs';
import { currentLayoutLibrary } from '../../../shared/layout-library.mjs';
import { canvasLayerPaintKey } from '../../../shared/canvas-layer-order.mjs';
import { getCanvasDefaultZ } from '../../../shared/canvas-layout.mjs';
import { validateCanvasLogicReferences } from '../../../shared/canvas-logic.mjs';
import { merge, validateSettings } from '../../../shared/model.mjs';
import type { Settings } from '../../types';
import { api, ApiError } from "../../state/store";
import { recordCanvasHistory, canvasSaveDisposition, sameWorkCopyOwner } from "../../../shared/canvas-editor-state.mjs";
import type { PanelContext } from "../types";
import "../../styles/canvas-editor.css";

type NodeValue = { logic?: import('../../../shared/canvas-logic.mjs').CanvasNodeLogic; frame?: import('../../../shared/canvas-text-frame.mjs').CanvasTextFrame; binding?: import('../../../shared/canvas-elements.mjs').CanvasBinding; x?: number; y?: number; scale?: number; z?: number; hidden?: boolean; locked?: boolean; deleted?: boolean; prefix?: string; suffix?: string; text?: string; css?: string; typography?: Parameters<typeof CanvasBuiltinProperties>[0]['value']['typography']; asset?: string };
type CustomElement = ReturnType<typeof createCanvasElement>;
type CanvasConfig = { version: 1; nodes: Record<string, NodeValue>; groups: { id: string; name: string; nodes: string[] }[]; elements: CustomElement[] };
type HistoryEntry = { canvas: CanvasConfig; configuration: Partial<Settings> };
const configurationSignature = (value: Partial<Settings>) => JSON.stringify({ ...value, canvas: undefined });
// 单独提交画布，其他配置仅发送与保存基线有差异的顶层项。
function configurationChanges(before: Partial<Settings>, after: Partial<Settings>): Partial<Settings> {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => key !== 'canvas' && JSON.stringify(value) !== JSON.stringify(before[key as keyof Settings])));
}
type Rect = { x: number; y: number; width: number; height: number };
type Measured = Rect & { id: string; parent: Rect; available: boolean };
const clone = (value: CanvasConfig) => structuredClone(value);
const canonical = (value: unknown) => validateCanvas(value || canvasDefaults) as CanvasConfig;
const signature = (value: CanvasConfig) => JSON.stringify(value);
const stageRect: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
function union(items: Rect[]): Rect {
  const x = Math.min(...items.map((item) => item.x)), y = Math.min(...items.map((item) => item.y));
  return { x, y, width: Math.max(...items.map((item) => item.x + item.width)) - x, height: Math.max(...items.map((item) => item.y + item.height)) - y };
}
const stockPreviewScenes = [['game', '比赛'], ['overtime', '加时提示'], ['veto', '地图 BP'], ['results', '赛后结算'], ['pause', '战术暂停'], ['technical', '技术暂停'], ['round', '回合结束'], ['announcement', '公告'], ['lineup', '阵容'], ['break', '待机']];

export default function CanvasEditor({ context }: { context: PanelContext }) {
  const initial = useMemo(() => canonical(context.settings.canvas), []);
  const saved = useRef(initial), current = useRef(initial);
  const [draft, setDraft] = useState(initial);
  const [layouts, setLayouts] = useState<LayoutCollection>(() => currentLayoutLibrary(context.settings) as LayoutCollection);
  const [editingId, setEditingId] = useState(() => currentLayoutLibrary(context.settings).activeId as string);
  const source = useRef<{ workCopy: WorkCopy; revision: string; id: string } | null>(null);
  const [sourceReady, setSourceReady] = useState(false);
  const [conflict, setConflict] = useState('');
  const editVersion = useRef(0);
  const collectionRequest = useRef(0);
  const [showLayouts, setShowLayouts] = useState(false);
  const [showFields, setShowFields] = useState(false);
  const [showLogic,setShowLogic]=useState(false);
  const [showMedia,setShowMedia]=useState(false);
  const [toolsMode, setToolsMode] = useStudioToolMode('tools');
  const [inspectorMode, setInspectorMode] = useStudioToolMode('inspector');
  const [rightTab, setRightTab] = useState<'layers'|'properties'>('layers');
  const [focusedSource,setFocusedSource] = useState<StudioElementSource|null>(null);
  const [previewPage,setPreviewPage] = useState<StudioSection|null>(null);
  const [activeTool,setActiveTool] = useState<string|null>(null);
  const activeToolRef=useRef(activeTool);activeToolRef.current=activeTool;
  const [drawing,setDrawing] = useState<{start:{x:number,y:number},end:{x:number,y:number}}|null>(null);
  const drawingRef=useRef(drawing);drawingRef.current=drawing;
  const [polygonPoints,setPolygonPoints] = useState<{x:number,y:number}[]>([]);
  const polygonRef=useRef(polygonPoints);polygonRef.current=polygonPoints;
  const curveDrag=useRef<{id:string;key:string;base:CanvasConfig;box:Measured;pointer:number}|null>(null);
  const frameDrag=useRef<{id:string;base:CanvasConfig;start:{x:number;y:number};width:number;height:number;ratioX:number;ratioY:number;pointer:number}|null>(null);
  const [polygonHover,setPolygonHover] = useState<{x:number,y:number}|null>(null);
  const layoutsRef = useRef(layouts); layoutsRef.current = layouts;
  const [editConfiguration, setEditConfiguration] = useState<Partial<Settings>>(() => layouts.items.find(item => item.id === editingId)?.configuration || {});
  const [savedConfiguration, setSavedConfiguration] = useState(editConfiguration);
  const savedConfigurationRef = useRef(savedConfiguration); savedConfigurationRef.current = savedConfiguration;
  const configurationRef = useRef(editConfiguration); configurationRef.current = editConfiguration;
  const editorSettings = useMemo(() => ({ ...merge(context.settings, editConfiguration), studio: editConfiguration.studio || context.settings.studio, media:editConfiguration.media||context.settings.media,logic:editConfiguration.logic||context.settings.logic, canvas: draft }) as Settings, [context.settings, editConfiguration, draft]);
  const canvasCatalog = useMemo(() => getCanvasCatalog(draft), [draft]);
  const canvasNodeMap = useMemo(() => Object.fromEntries(canvasCatalog.map(entry => [entry.id, entry])), [canvasCatalog]);
  const catalogRef = useRef({ catalog: canvasCatalog, nodes: canvasNodeMap }); catalogRef.current = { catalog: canvasCatalog, nodes: canvasNodeMap };
  const canvasSelectionRoots = (ids: string[]) => selectRoots(ids, current.current);
  const [selection, setSelection] = useState<string[]>(['scoreboard']);
  const selectionRef = useRef(selection); selectionRef.current = selection;
  const [scene, setScene] = useState('game');
  const [manageScenes, setManageScenes] = useState(false);
  const [sceneName, setSceneName] = useState('');
  const customScenes = editorSettings.broadcast.customScenes;
  const scenes = [...stockPreviewScenes, ...customScenes.map(({id, name}) => [id, name])];
  const customScene = customScenes.find(({id}) => id === scene);
  const sceneScope = customScene || ['veto', 'results', 'lineup', 'break'].includes(scene) ? {scene} : {};
  useEffect(() => {
    if (scene.startsWith('scene_') && !customScene) setScene('game');
  }, [scene, customScene]);
  const [previewStage, setPreviewStage] = useState<HTMLElement | null>(null);
  const ready = previewStage !== null;
  const [boxes, setBoxes] = useState<Record<string, Measured>>({});
  const boxesRef = useRef(boxes); boxesRef.current = boxes;
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['scoreboard']));
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [showDeleted, setShowDeleted] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(busy); busyRef.current = busy;
  const [snap, setSnap] = useState(true);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [cssNode, setCssNode] = useState<{ id: string; name: string; originalCss: string } | null>(null);
  const [groupName, setGroupName] = useState('');
  const [panelOpen, setPanelOpen] = useState(true);
  const [browserFullscreen, setBrowserFullscreen] = useState(!!document.fullscreenElement);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [panelPosition, setPanelPosition] = useState<{ x: number; y: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const panelDrag = useRef<{ pointer: number; x: number; y: number; left: number; top: number } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const recoveryInput = useRef<HTMLInputElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  // Zoom belongs to the editor viewport only. Position is a fraction of the enlarged
  // surface, so resizing the workbench keeps the same part of the canvas in view.
  const [view, setView] = useState({ zoom: 100, x: 0, y: 0 });
  useLayoutEffect(() => {
    const area = workspace.current;
    if (!area) return;
    const targetArea = area;
    const levels = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 600, 800];
    let steps = 0, pending = 0, x = 0, y = 0;
    const listeners: Window[] = [];
    function applyZoom() {
      pending = 0;
      const delta = steps;
      steps = 0;
      const rect = surface.current?.getBoundingClientRect();
      if (!delta || !rect?.width || !rect.height) return;
      const anchorX = (x - rect.left) / rect.width - 0.5;
      const anchorY = (y - rect.top) / rect.height - 0.5;
      setView(previous => {
        const index = Math.max(0, Math.min(levels.length - 1, levels.indexOf(previous.zoom) + delta));
        const zoom = levels[index];
        if (zoom === previous.zoom) return previous;
        const limit = Math.max(0, (1 - 100 / zoom) / 2);
        const offset = (old: number, anchor: number) =>
          Math.max(-limit, Math.min(limit, (old + anchor) * previous.zoom / zoom - anchor));
        return { zoom, x: offset(previous.x, anchorX), y: offset(previous.y, anchorY) };
      });
    }
    function wheel(event: WheelEvent) {
      if (!event.deltaY) return;
      if (event.buttons || drag.current || resizing.current || frameDrag.current || curveDrag.current || drawingRef.current) return;
      const pageSize = event.ctrlKey ? targetArea.clientWidth : targetArea.clientHeight;
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? pageSize : 1;
      const delta = event.deltaY * scale;
      if (!event.altKey && !event.ctrlKey) {
        event.preventDefault();
        x = event.clientX; y = event.clientY;
        if (event.currentTarget !== targetArea) {
          const frameRect = frame.current?.getBoundingClientRect();
          if (frameRect) { x += frameRect.left; y += frameRect.top; }
        }
        steps -= Math.sign(delta);
        if (!pending) pending = requestAnimationFrame(applyZoom);
        return;
      }
      const rect = surface.current?.getBoundingClientRect();
      if (!rect || view.zoom <= 100) return;
      event.preventDefault();
      const limit = (1 - 100 / view.zoom) / 2;
      const amount = delta / Math.max(1, event.ctrlKey ? rect.width : rect.height);
      setView(previous => event.ctrlKey
        ? { ...previous, x: Math.max(-limit, Math.min(limit, previous.x - amount)) }
        : { ...previous, y: Math.max(-limit, Math.min(limit, previous.y - amount)) });
    }
    targetArea.addEventListener('wheel', wheel, { passive: false });
    const attachFrameWheel = () => {
      const child = frame.current?.contentWindow;
      if (!child || listeners.includes(child)) return;
      child.addEventListener('wheel', wheel, { passive: false });
      listeners.push(child);
    };
    attachFrameWheel();
    frame.current?.addEventListener('load', attachFrameWheel);
    return () => {
      targetArea.removeEventListener('wheel', wheel);
      frame.current?.removeEventListener('load', attachFrameWheel);
      for (const child of listeners) child.removeEventListener('wheel', wheel);
      cancelAnimationFrame(pending);
    };
  }, [view.zoom]);
  const history = useRef<{ past: HistoryEntry[]; future: HistoryEntry[] }>({ past: [], future: [] });
  const drag = useRef<{ pointer: number; x: number; y: number; base: CanvasConfig; ids: string[]; box: Rect; metrics: Record<string, Measured> } | null>(null);
  const resizing = useRef<{ pointer: number; id: string; corner: string; base: CanvasConfig; box: Measured; start: { x: number; y: number }; opposite: { x: number; y: number }; textFrame?: import('../../../shared/canvas-text-frame.mjs').CanvasTextFrame } | null>(null);
  const configurationDirty = useMemo(() => configurationSignature(editConfiguration) !== configurationSignature(savedConfiguration), [editConfiguration, savedConfiguration]);
  const draftSignature = useMemo(() => signature(draft), [draft]);
  const savedCanvasSignature = useMemo(() => signature(saved.current), [savedConfiguration]);
  const dirty = draftSignature !== savedCanvasSignature || configurationDirty;
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const editingIdRef = useRef(editingId); editingIdRef.current = editingId;
  const selected = selection.length === 1 ? canvasNodeMap[selection[0]] : null;
  const value = selected ? draft.nodes[selected.id] || {} : {};
  const selectedElement = selected ? draft.elements.find((element) => element.id === selected.id) : null;
  function isTextNode(id:string){const entry=canvasNodeMap[id];if(entry?.text)return true;const element=current.current.elements.find(element=>element.id===id);return element&&(['text','gsi'].includes(element.type)||element.type==='setting'&&resolveCanvasBinding(editorSettings,canvasElementBinding(element))?.type!=='image');}
  const selectedIsText=!!selected&&!!isTextNode(selected.id);
  const kindLabel = (kind: string) => canvasKindLabels[kind as keyof typeof canvasKindLabels] || kind;
  const sourceLabel = (source: string) => canvasSourceLabels[source as keyof typeof canvasSourceLabels] || source;
  function matchesEntry(entry: typeof canvasCatalog[number]) {
    const term = search.trim().toLowerCase();
    return (kindFilter === 'all' || entry.kind === kindFilter) && (sourceFilter === 'all' || entry.source === sourceFilter)
      && (!term || [entry.name, entry.id, entry.binding, entry.description, kindLabel(entry.kind), sourceLabel(entry.source)].some((value) => String(value || '').toLowerCase().includes(term)));
  }
  useEffect(() => {
    if (!selection.length) return;
    setExpanded((previous) => {
      const next = new Set(previous);
      for (const id of selection) for (const parent of canvasAncestors(id)) next.add(parent);
      return next.size === previous.size ? previous : next;
    });
    if (search && !selection.some((id) => canvasNodeMap[id] && [canvasNodeMap[id].name, id, canvasNodeMap[id].binding, canvasNodeMap[id].description, kindLabel(canvasNodeMap[id].kind), sourceLabel(canvasNodeMap[id].source)].some((value) => String(value || '').toLowerCase().includes(search.toLowerCase())))) setSearch('');
    if (kindFilter !== 'all' && !selection.some((id) => canvasNodeMap[id]?.kind === kindFilter)) setKindFilter('all');
    if (sourceFilter !== 'all' && !selection.some((id) => canvasNodeMap[id]?.source === sourceFilter)) setSourceFilter('all');
    if (!panelOpen || panelCollapsed) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        panel.current?.querySelector<HTMLElement>(`[data-layer-id="${selection.at(-1)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [selection, panelOpen, panelCollapsed]);
  const keepPanelVisible = useCallback((position: { x: number; y: number }) => {
    const bounds = panel.current?.getBoundingClientRect();
    return {
      x: Math.max(8, Math.min(position.x, window.innerWidth - (bounds?.width || 287) - 8)),
      y: Math.max(62, Math.min(position.y, window.innerHeight - (bounds?.height || 44) - 38)),
    };
  }, []);
  useEffect(() => {
    if (!panelOpen || !panel.current) return;
    const clamp = () => setPanelPosition((position) => position ? keepPanelVisible(position) : null);
    const observer = new ResizeObserver(clamp);
    observer.observe(panel.current);
    window.addEventListener('resize', clamp);
    return () => { observer.disconnect(); window.removeEventListener('resize', clamp); };
  }, [panelOpen, panelCollapsed, keepPanelVisible]);
  function beginPanelDrag(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    const bounds = panel.current!.getBoundingClientRect();
    panelDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: bounds.left, top: bounds.top };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function movePanel(event: React.PointerEvent<HTMLElement>) {
    const moving = panelDrag.current;
    if (!moving || moving.pointer !== event.pointerId) return;
    setPanelPosition(keepPanelVisible({ x: moving.left + event.clientX - moving.x, y: moving.top + event.clientY - moving.y }));
  }
  function endPanelDrag(event: React.PointerEvent<HTMLElement>) {
    if (panelDrag.current?.pointer !== event.pointerId) return;
    panelDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  const dirtyEvent = (value: boolean) => window.dispatchEvent(new CustomEvent('fluent-canvas-dirty', { detail: value }));
  useEffect(() => {
    const listener = () => setBrowserFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', listener);
    return () => document.removeEventListener('fullscreenchange', listener);
  }, []);
  async function fullscreen() {
    try {
      if (window.desktop) await window.desktop.invoke('toggle-fullscreen');
      else if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (error) { setMessage(error instanceof Error ? error.message : '无法切换全屏'); }
  }
  // 统一规范化草稿并清理失效的选择和测量结果。拖动预览跳过逐帧写入撤销记录。
  function replace(next: CanvasConfig, record = true) {
    const normalized = canonical(next);
    if (signature(normalized) === signature(current.current)) return;
    if (record) recordCanvasHistory(history.current, { canvas: clone(current.current), configuration: configurationRef.current });
    editVersion.current++;
    const nextMap = getCanvasNodeMap(normalized);
    const nextSelection = selectionRef.current.filter(id => nextMap[id]);
    if (nextSelection.length !== selectionRef.current.length) { selectionRef.current = nextSelection; setSelection(nextSelection); }
    if (Object.keys(boxesRef.current).some(id => !nextMap[id])) { boxesRef.current = Object.fromEntries(Object.entries(boxesRef.current).filter(([id]) => nextMap[id])); setBoxes(boxesRef.current); }
    setCssNode(previous => previous && nextMap[previous.id] ? previous : null);
    current.current = normalized; setDraft(normalized);
  }
  function change(ids: string[], patch: Partial<NodeValue>) {
    const next = clone(current.current);
    for (const id of ids) next.nodes[id] = { ...next.nodes[id], ...patch };
    if(Object.hasOwn(patch,'logic')){try{validateCanvasLogicReferences({...editorSettings,canvas:next});}catch(issue){setMessage(issue instanceof Error?issue.message:'联动规则无效');return;}}
    replace(next);
  }
  function undo() {
    const previous = history.current.past.pop(); if (!previous) return;
    history.current.future.push({ canvas: clone(current.current), configuration: configurationRef.current }); editVersion.current++; configurationRef.current = previous.configuration; setEditConfiguration(previous.configuration); replace(previous.canvas, false);
  }
  function redo() {
    const next = history.current.future.pop(); if (!next) return;
    recordCanvasHistory(history.current, { canvas: clone(current.current), configuration: configurationRef.current }, false);
    editVersion.current++; configurationRef.current = next.configuration; setEditConfiguration(next.configuration); replace(next.canvas, false);
  }
  // 绑定已有设置的控件以实际设置值为比较基线，避免编辑控件定义时写回旧值。
  function editStudio(input: unknown) {
    try {
      const studio = validateStudio(input);
      const before = configurationRef.current.studio || studioDefaults;
      const values = Object.fromEntries(Object.entries(studio.values).filter(([id, value]) => {
        const field = before.fields.find(field => field.id === id);
        let previous: unknown = before.values[id];
        if (field?.settingPath) { try { previous = getStudioValue(editorSettings, id); } catch { previous = undefined; } }
        return !Object.is(value, previous);
      }));
      const next = applyStudioValues({ ...editorSettings, studio }, values);
      const { layoutLibrary: ignored, ...configuration } = next;
      if (configurationSignature(configuration) === configurationSignature(configurationRef.current)) return;
      recordCanvasHistory(history.current, { canvas: clone(current.current), configuration: configurationRef.current });
      editVersion.current++; configurationRef.current = configuration; setEditConfiguration(configuration); setMessage('');
    } catch (issue) { setMessage(issue instanceof Error ? issue.message : '设置控件无效'); }
  }
  // 控件、联动和媒体使用整块替换，以便删除条目后旧数据不会被合并回来。
  function editSettings(patch: Partial<Settings>, reportToInput = false) {
    try {
      const base = { ...context.settings, ...configurationRef.current, canvas: current.current };
      const candidate = merge(base, patch) as Settings;
      if (patch.studio) candidate.studio = patch.studio;
      if (patch.logic) candidate.logic = patch.logic;
      if (patch.media) candidate.media = patch.media;
      validateSettings(candidate);
      const { layoutLibrary: ignored, canvas: ignoredCanvas, ...configuration } = candidate;
      if (configurationSignature(configuration) === configurationSignature(configurationRef.current)) return;
      recordCanvasHistory(history.current, { canvas: clone(current.current), configuration: configurationRef.current });
      editVersion.current++; configurationRef.current = configuration;
      setEditConfiguration(configuration);
      setMessage('联动规则和媒体设置已加入草稿，保存 UI 后生效。');
    } catch (issue) {
      if (reportToInput) throw issue;
      setMessage(issue instanceof Error ? issue.message : '配置无效');
    }
  }
  // 删除前先确认场景没有专属图层。若它是当前播出场景，配置回退到比赛场景。
  function editScene(action: 'add' | 'rename' | 'remove') {
    const name = sceneName.trim();
    if (action !== 'add' && !customScene || action !== 'remove' && !name) return;
    const broadcast = editorSettings.broadcast;
    if (action === 'add') {
      const id = `scene_${crypto.randomUUID()}`;
      editSettings({broadcast:{...broadcast, customScenes:[...customScenes,{id,name}]}});
      setScene(id); setSelection([]);
    } else if (action === 'rename') {
      editSettings({broadcast:{...broadcast, customScenes:customScenes.map(item=>item.id===scene?{...item,name}:item)}});
    } else {
      if (current.current.elements.some(element=>element.scene===scene)) {
        setMessage('请先删除此场景中的图层，再删除场景。');
        return;
      }
      editSettings({broadcast:{...broadcast, scene:broadcast.scene===scene?'game':broadcast.scene, customScenes:customScenes.filter(item=>item.id!==scene)}});
      setScene('game'); setSelection([]);
    }
    setSceneName('');
  }
  useEffect(()=>{const open=(event:Event)=>{const detail=(event as CustomEvent<StudioElementSource>).detail;if(detail){setFocusedSource(detail);setShowFields(true);setShowLayouts(false);setShowLogic(false);setShowMedia(false);}};window.addEventListener('fluent-open-studio-field',open);return()=>window.removeEventListener('fluent-open-studio-field',open);},[]);
  function bindSelected(source: StudioElementSource) {
    const id=selectionRef.current.length===1?selectionRef.current[0]:null;if(!id||canvasLocked(current.current,id))return;
    const next=clone(current.current),element=next.elements.find(element=>element.id===id);
    if(element){if(element.type!=='setting'){const replacement=createCanvasElement('setting',{...source,id:element.id,name:element.name,width:element.width,height:element.height,fontFamily:element.fontFamily,fontAsset:element.fontAsset,fontSize:element.fontSize,fontWeight:element.fontWeight,color:element.color,align:element.align});Object.assign(element,replacement);}delete element.fieldId;delete element.settingPath;Object.assign(element,source);}
    else next.nodes[id]={...next.nodes[id],binding:'fieldId'in source?{source:'custom',fieldId:source.fieldId}:{source:'setting',path:source.settingPath}};
    replace(next);setRightTab('properties');setMessage('已关联：主界面输入会实时更新这个图层。保存 UI 后应用于正式输出。');
  }
  function addSettingElement(source: { fieldId: string } | { settingPath: string }) {
    const element = createCanvasElement('setting', {...source, ...sceneScope});
    const next = clone(current.current); next.elements.push(element); next.nodes[element.id] = { x: 0.4, y: 0.4, z: 150 };
    replace(next); setSelection([element.id]); setRightTab('properties'); setPanelOpen(true); setPanelCollapsed(false);
  }
  function resetPosition() {
    change(canvasSelectionRoots(selectionRef.current).filter((id) => !canvasLocked(current.current, id)), { x: 0, y: 0 });
    setMenu(null);
  }
  function resetTransform() {
    change(canvasSelectionRoots(selectionRef.current).filter((id) => !canvasLocked(current.current, id)), { x: 0, y: 0, scale: 1 }); setMenu(null);
  }
  function deleteSelected() {
    if (busy || cssNode) return;
    const next = deleteCanvasSelection(current.current, selectionRef.current) as CanvasConfig;
    replace(next); setSelection((ids) => ids.filter((id) => getCanvasNodeMap(next)[id] && !canvasDeleted(next, id))); setMenu(null);
  }
  const deleteCurrent = useRef(deleteSelected); deleteCurrent.current = deleteSelected;
  function restoreSelected(ids = selectionRef.current) {
    replace(restoreCanvasSelection(current.current, ids) as CanvasConfig); setMenu(null);
  }
  function openCustomization() {
    if (dirty) { setMessage('请先保存 UI 或取消修改，再前往自定义设置；当前草稿已保留。'); return; }
    const id = selectionRef.current.length === 1 ? selectionRef.current[0] : null;
    const entry = id ? getCanvasNodeMap(current.current)[id] : null;
    const element = entry ? frame.current?.contentDocument?.querySelector<HTMLElement>(entry.selector) : null;
    const playerBinding = entry?.playerBinding;
    let steamId = '';
    if (playerBinding?.kind === 'lineup' && playerBinding.team) steamId = editorSettings.teams[playerBinding.team as 'A' | 'B'].roster?.[(playerBinding.slot || 1) - 1] || '';
    if (playerBinding?.kind === 'impact') {
      steamId = context.match.players.filter((player) => player.team === context.match.winner).sort((a, b) => b.roundKills - a.roundKills || b.damage - a.damage)[0]?.id || '';
    }
    if (!/^7656119\d{10}$/.test(steamId) && playerBinding) {
      const playerSource = ['roster', 'lineup'].includes(playerBinding.kind) ? playerBinding.team === 'B' ? 'rosterRight' : 'rosterLeft' : 'observed';
      steamId = resolveCanvasPlayerImage({ playerSource, playerSlot: playerBinding.slot || 1, assetField: playerBinding.asset }, editorSettings, context.match).steamId;
    }
    // Editor scenes use simulated players; prefer the actual control session's observed/roster identity.
    if (!/^7656119\d{10}$/.test(steamId)) steamId = element?.closest<HTMLElement>('[data-steamid]')?.dataset.steamid || '';
    window.dispatchEvent(new CustomEvent('fluent-open-customization', { detail: { section: 'players', ...(steamId && /^7656119\d{10}$/.test(steamId) ? { steamId } : {}) } }));
  }
  function editCss() {
    const id = selectionRef.current.length === 1 ? selectionRef.current[0] : null;
    if (!id || canvasLocked(current.current, id)) return;
    const entry = getCanvasNodeMap(current.current)[id];
    const document = frame.current?.contentDocument, element = document?.querySelector<HTMLElement>(entry.selector);
    const computed = element && document?.defaultView?.getComputedStyle(element);
    const properties = ['display', 'position', 'width', 'height', 'padding', 'margin', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'color', 'background-color', 'border', 'border-radius', 'opacity', 'object-fit'];
    const originalCss = computed ? properties.map((key) => `${key}: ${computed.getPropertyValue(key)};`).join('\n') : '/* 此元素在当前预览场景中未显示。 */';
    setCssNode({ id, name: entry.name, originalCss }); setMenu(null);
  }
  function addElement(type: string) {
    if (![...canvasShapeTypes,'text', 'image', 'gsi', 'steam-image', 'setting'].includes(type)) return;
    if(isCanvasShapeType(type)){setActiveTool(type);setPolygonPoints([]);setDrawing(null);setMessage(type==='polygon'?'在画布上逐点单击，双击或 Enter 完成，Esc 取消。':'在画布上按住并拖动，松开完成绘制；Esc 取消。');return;}
    if (type === 'setting') { setShowFields(true); setShowLayouts(false); return; }
    const element = createCanvasElement(type as 'text' | 'image' | 'gsi' | 'steam-image', sceneScope);
    const next = clone(current.current); next.elements.push(element);
    next.nodes[element.id] = { x: 0.4, y: 0.4, z: 150 };
    replace(next); setSelection([element.id]); setRightTab('properties'); setPanelOpen(true); setPanelCollapsed(false);
  }
  function editElement(element: CustomElement) {
    const next = clone(current.current); next.elements = next.elements.map((item) => item.id === element.id ? element : item);if(isTextNode(element.id)&&next.nodes[element.id]?.frame)next.nodes[element.id].frame={...next.nodes[element.id].frame!,width:element.width,height:element.height};replace(next);
  }
  function removeElement(id: string) {
    if (canvasLocked(current.current, id)) return;
    if (!window.confirm('删除这个自定义元素？保存后将从所有输出中移除。')) return;
    const next = clone(current.current); next.elements = next.elements.filter((item) => item.id !== id); delete next.nodes[id];
    next.groups = next.groups.map((group) => ({ ...group, nodes: group.nodes.filter((key) => key !== id) })).filter((group) => group.nodes.length);
    replace(next); setSelection([]);
  }
  function choose(id: string, multiple = false) {
    setSelection((previous) => multiple ? previous.includes(id) ? previous.filter((key) => key !== id) : [...previous, id] : [id]);
    setMenu(null);
  }
  // 把 iframe 中的屏幕测量值换算到 1920 宽的逻辑画布，相对父层的位置更新也使用同一套测量值。
  const measure = useCallback(() => {
    const { catalog: canvasCatalog, nodes: canvasNodeMap } = catalogRef.current;
    const document = frame.current?.contentDocument, stage = document?.querySelector<HTMLElement>('.overlay-stage');
    if (!stage) return;
    const bounds = stage.getBoundingClientRect(), scale = bounds.width / 1920;
    if (scale <= 0) return;
    const result: Record<string, Measured> = {};
    const parentRects = new Map<Element, DOMRect>([[stage, bounds]]);
    for (const entry of canvasCatalog) {
      const element = stage.querySelector<HTMLElement>(entry.selector);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      const parent = entry.parent ? stage.querySelector<HTMLElement>(canvasNodeMap[entry.parent].selector) : stage;
      if (parent && !parentRects.has(parent)) parentRects.set(parent, parent.getBoundingClientRect());
      const parentBox = parent ? parentRects.get(parent)! : bounds;
      const style = document!.defaultView!.getComputedStyle(element);
      result[entry.id] = { id: entry.id, x: (rect.left - bounds.left) / scale, y: (rect.top - bounds.top) / scale, width: rect.width / scale, height: rect.height / scale,
        parent: { x: (parentBox.left - bounds.left) / scale, y: (parentBox.top - bounds.top) / scale, width: parentBox.width / scale || 1920, height: parentBox.height / scale || 1080 },
        available: rect.width > 0 && rect.height > 0 && style.display !== 'none' && !element.closest('[hidden]'),
      };
    }
    if (JSON.stringify(boxesRef.current) !== JSON.stringify(result)) { boxesRef.current = result; setBoxes(result); }
  }, []);
  function sendDraft() {
    frame.current?.contentWindow?.postMessage({ type: 'fluent-canvas-draft', canvas: current.current, configuration: configurationRef.current, scene }, location.origin);
  }
  // iframe 的 load 可能早于 React 挂载。只有实际舞台节点存在，才能开始测量并订阅后续 HUD 更新。
  const attachPreview = useCallback(() => {
    const stage = frame.current?.contentDocument?.querySelector<HTMLElement>('.overlay-stage') ?? null;
    setPreviewStage(stage);
  }, []);
  useLayoutEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.origin === location.origin && event.source === frame.current?.contentWindow && event.data?.type === 'fluent-canvas-ready') attachPreview();
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [attachPreview]);
  useEffect(() => { if (previewStage) sendDraft(); }, [draft, scene, previewStage, editingId, layouts, editConfiguration]);
  useEffect(() => {
    let next = 0;
    const first = requestAnimationFrame(() => { next = requestAnimationFrame(measure); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(next); };
  }, [draft, scene, measure]);
  useLayoutEffect(() => {
    if (!previewStage) return;
    const stage = previewStage, document = stage.ownerDocument;
    let pending = 0;
    const schedule = () => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0; measure();
        // Only moving geometry needs a continuous measurement loop.
        if (stage.getAnimations({ subtree: true }).some(animation => animation.playState === 'running')) schedule();
      });
    };
    const resize = new ResizeObserver(schedule); resize.observe(stage);
    const mutations = new MutationObserver(schedule);
    mutations.observe(stage, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    stage.addEventListener('load', schedule, true); stage.addEventListener('animationstart', schedule, true); stage.addEventListener('transitionrun', schedule, true);
    document.fonts.addEventListener('loadingdone', schedule); window.addEventListener('resize', schedule);
    schedule();
    return () => { cancelAnimationFrame(pending); resize.disconnect(); mutations.disconnect(); stage.removeEventListener('load', schedule, true); stage.removeEventListener('animationstart', schedule, true); stage.removeEventListener('transitionrun', schedule, true); document.fonts.removeEventListener('loadingdone', schedule); window.removeEventListener('resize', schedule); };
  }, [previewStage, measure]);
  useEffect(() => { dirtyEvent(dirty); }, [dirty]);
  useEffect(() => () => { dirtyEvent(false); }, []);
  useEffect(() => {
    const changed = (event: Event) => {
      if (!source.current || source.current.workCopy.token === (event as CustomEvent<{token: string}>).detail?.token) return;
      if (dirtyRef.current || busyRef.current) setConflict('工作副本已更换。当前草稿已保留，请回到原工作副本另存，或下载恢复草稿。');
      // Refresh even when switching back to identical default settings.
      const request = ++collectionRequest.current;
      void api<LayoutCollection>('layouts').then(next => {
        if (request !== collectionRequest.current) return;
        layoutsRef.current = next; setLayouts(next);
        if (!dirtyRef.current && !busyRef.current && !next.workCopy?.switching) adoptLayout(next, next.activeId);
      }).catch(error => setMessage(error instanceof Error ? error.message : '无法刷新工作副本'));
    };
    window.addEventListener('fluent-work-copy-invalidated', changed);
    return () => window.removeEventListener('fluent-work-copy-invalidated', changed);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const request = ++collectionRequest.current;
    void api<LayoutCollection>('layouts').then(next => {
      if (cancelled || request !== collectionRequest.current) return;
      layoutsRef.current = next; setLayouts(next);
      const item = next.items.find(item => item.id === editingIdRef.current) || next.items.find(item => item.id === next.activeId)!;
      if (!next.workCopy || !item?.revision) return;
      const origin = source.current;
      if (dirtyRef.current || busyRef.current) {
        if (!origin) {
          if (signature(canonical(item.configuration.canvas)) === signature(saved.current) && configurationSignature(item.configuration) === configurationSignature(savedConfigurationRef.current)) {
            source.current = { workCopy: next.workCopy, revision: item.revision, id: item.id }; setSourceReady(true);
          } else setConflict('打开期间工作副本已更新。草稿已保留，请下载或重新加载。');
        } else if (!busyRef.current && (origin.workCopy.token !== next.workCopy.token || origin.revision !== item.revision || origin.id !== item.id)) setConflict('工作副本或布局已更新。草稿已保留，可回到原工作副本另存。');
        return;
      }
      adoptLayout(next, item.id);
    }).catch(error => { if (!cancelled) setMessage(error instanceof Error ? error.message : '无法读取布局版本'); });
    return () => { cancelled = true; };
  }, [context.settings]);
  function adoptLayout(collection: LayoutCollection, id: string) {
    const item = collection.items.find(item => item.id === id); if (!item) return;
    const incoming = canonical(item.configuration.canvas); collectionRequest.current++;
    saved.current = incoming; current.current = incoming; setDraft(incoming); setEditingId(id); editingIdRef.current = id;
    configurationRef.current = item.configuration; setEditConfiguration(item.configuration); savedConfigurationRef.current = item.configuration; setSavedConfiguration(item.configuration);
    layoutsRef.current = collection; setLayouts(collection);
    source.current = collection.workCopy && item.revision ? { workCopy: collection.workCopy, revision: item.revision, id } : null;
    setSourceReady(!!source.current); setConflict(''); editVersion.current++;
    history.current = { past: [], future: [] }; setSelection([]); selectionRef.current = []; setBoxes({}); boxesRef.current = {}; setMenu(null); setCssNode(null);
  }
  // 切换编辑方案前先处理未保存草稿。选择、测量和撤销历史都按方案重置。
  function editLayout(id: string, collection = layoutsRef.current) {
    if (busyRef.current || id === editingIdRef.current || !collection.items.some(item => item.id === id)) return;
    if (dirtyRef.current && !window.confirm('放弃尚未保存的画布修改？')) return;
    adoptLayout(collection, id); setMessage('');
  }
  function receiveLayouts(next: LayoutCollection) {
    layoutsRef.current = next; setLayouts(next);
    const id = next.items.some(item => item.id === editingIdRef.current) ? editingIdRef.current : next.activeId;
    if (!dirtyRef.current && !busyRef.current) adoptLayout(next, id);
  }
  useEffect(()=>{const open=(event:Event)=>{const next=(event as CustomEvent<LayoutCollection&{importedIds?:string[]}>).detail;if(!next?.items)return;receiveLayouts(next);const id=next.importedIds?.at(-1);if(id)editLayout(id,next);setShowLayouts(true);setShowFields(false);setMessage('已导入完整 UI。正在编辑导入的方案；启用后才切换正式输出。');};window.addEventListener('fluent-open-ui-scheme',open);window.dispatchEvent(new Event('fluent-canvas-ready'));return()=>window.removeEventListener('fluent-open-ui-scheme',open);},[]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (signature(current.current) !== signature(saved.current) || configurationSignature(configurationRef.current) !== configurationSignature(savedConfigurationRef.current)) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);
  function nudge(x: number, y: number) {
    const next = clone(current.current);
    for (const id of canvasSelectionRoots(selectionRef.current)) {
      const metric = boxesRef.current[id]; if (!metric || canvasLocked(next, id)) continue;
      next.nodes[id] = { ...next.nodes[id], x: (next.nodes[id]?.x || 0) + x / metric.parent.width, y: (next.nodes[id]?.y || 0) + y / metric.parent.height };
    }
    replace(next);
  }
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if(activeToolRef.current)return;
      if (busyRef.current || document.querySelector('[aria-modal="true"]:not([hidden])')) return;
      if ((event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true],.cm-editor')) || document.querySelector('.canvas-css-backdrop')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
      else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); const step = event.shiftKey ? 10 : 1; nudge(event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0); }
      else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteCurrent.current(); }
      else if (event.key === 'Escape') {
        setMenu(null);
        if (window.desktop) void window.desktop.invoke('state').then((state) => { if (state.fullscreen) return window.desktop!.invoke('exit-fullscreen'); }).catch(() => {});
        else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      }
    };
    window.addEventListener('keydown', keyboard); return () => window.removeEventListener('keydown', keyboard);
  }, []);
  function point(event: { clientX: number; clientY: number }) {
    const rect = surface.current!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * 1920 / rect.width, y: (event.clientY - rect.top) * 1080 / rect.height, scale: rect.width / 1920 };
  }
  // 重叠图层按绘制顺序命中，同一路径下默认优先子层，按 Alt 时优先父层。
  function hit(point: { x: number; y: number }, parent = false) {
    const candidates = Object.values(boxesRef.current).filter((box) => box.available && point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height && !canvasLocked(current.current, box.id) && !canvasDeleted(current.current, box.id) && ![box.id, ...canvasAncestors(box.id)].some((id) => current.current.nodes[id]?.hidden));
    candidates.sort((a,b)=>{const ak=canvasLayerPaintKey(current.current,a.id),bk=canvasLayerPaintKey(current.current,b.id);for(let index=0;index<Math.min(ak.length,bk.length);index++)if(ak[index]!==bk[index])return ak[index]-bk[index];return(parent?ak.length-bk.length:bk.length-ak.length)||a.width*a.height-b.width*b.height;});
    return candidates[0]?.id;
  }
  function contextMenu(event: React.MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    measure();
    const p = point(event);
    const insideSelection = selectionRef.current.some((id) => { const box = boxesRef.current[id]; return box?.available && p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height; });
    if (!(selectionRef.current.length > 1 && insideSelection) || event.altKey) {
      const id = hit(p, event.altKey); if (!id) { setMenu(null); return; }
      selectionRef.current = [id]; setSelection([id]);
    }
    setMenu({ x: event.clientX, y: event.clientY });
  }
  function beginDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || busy) return;
    // 上一帧的异步测量可能还没执行，首次按下直接使用屏幕上的实际布局。
    measure();
    const p = point(event);
    const currentSelection = canvasSelectionRoots(selectionRef.current);
    const inBox = (box: Measured) => box.available && p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;
    let picked = currentSelection.find((id) => boxesRef.current[id] && inBox(boxesRef.current[id]));
    if (!picked || event.altKey) {
      picked = hit(p, event.altKey);
    }
    if (!picked) { if (!event.shiftKey) setSelection([]); return; }
    let ids = selectionRef.current;
    if (event.shiftKey) { ids = ids.includes(picked) ? ids : [...ids, picked]; setSelection(ids); }
    else if (!ids.includes(picked)) { ids = [picked]; setSelection(ids); }
    ids = canvasSelectionRoots(ids).filter((id) => boxesRef.current[id] && !canvasLocked(current.current, id));
    if (!ids.length) return;
    drag.current = { pointer: event.pointerId, x: p.x, y: p.y, base: clone(current.current), ids, box: union(ids.map((id) => boxesRef.current[id])), metrics: structuredClone(boxesRef.current) };
    event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); setMenu(null);
  }
  // 文字默认调整显示区域，按 Alt 改为整体缩放。没有文字框时从实测尺寸推算初始框。
  function beginResize(event: React.PointerEvent<HTMLButtonElement>, id: string, corner: string) {
    if (event.button !== 0 || busy || selection.length !== 1 || canvasLocked(current.current, id) || !boxesRef.current[id]) return;
    event.stopPropagation(); event.preventDefault();
    const box = structuredClone(boxesRef.current[id]), start = point(event);
    const textFrame=isTextNode(id)&&!event.altKey?(current.current.nodes[id]?.frame||{width:Math.max(1,Math.min(3840,box.width/(current.current.nodes[id]?.scale||1))),height:Math.max(1,Math.min(2160,box.height/(current.current.nodes[id]?.scale||1))),overflow:'clip' as const,wrap:false}):undefined;
    resizing.current = { pointer: event.pointerId, id, corner, base: clone(current.current), box, start, textFrame, opposite: { x: box.x + (corner.includes('w') ? box.width : 0), y: box.y + (corner.includes('n') ? box.height : 0) } };
    surface.current!.setPointerCapture(event.pointerId); setMenu(null);
  }
  function moveResize(event: React.PointerEvent<HTMLDivElement>) {
    const resizingNow = resizing.current; if (!resizingNow || resizingNow.pointer !== event.pointerId) return false;
    const p = point(event), { box, corner, id, base, start } = resizingNow;
    const handle = { x: box.x + (corner.includes('w') ? 0 : box.width) + p.x - start.x, y: box.y + (corner.includes('n') ? 0 : box.height) + p.y - start.y };
    if(resizingNow.textFrame){const frame=resizingNow.textFrame,ratioX=box.width/frame.width,ratioY=box.height/frame.height;const width=Math.max(1,Math.min(3840,(corner.includes('w')?resizingNow.opposite.x-handle.x:handle.x-resizingNow.opposite.x)/ratioX)),height=Math.max(1,Math.min(2160,(corner.includes('n')?resizingNow.opposite.y-handle.y:handle.y-resizingNow.opposite.y)/ratioY));const next=clone(base);next.nodes[id]={...next.nodes[id],frame:{...frame,width:Math.round(width*100)/100,height:Math.round(height*100)/100},x:(base.nodes[id]?.x||0)+(corner.includes('w')?box.width-width*ratioX:0)/box.parent.width,y:(base.nodes[id]?.y||0)+(corner.includes('n')?box.height-height*ratioY:0)/box.parent.height};replace(next,false);return true;}
    const nextRect = canvasResize(box, corner, handle, base.nodes[id]?.scale || 1);
    const next = clone(base);
    next.nodes[id] = { ...next.nodes[id], scale: nextRect.scale, x: (base.nodes[id]?.x || 0) + (nextRect.x - box.x) / box.parent.width, y: (base.nodes[id]?.y || 0) + (nextRect.y - box.y) / box.parent.height };
    replace(next, false); return true;
  }
  // 吸附用屏幕像素换算容差，位移则以各节点父层尺寸为基准写回。
  function moveDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (moveResize(event)) return;
    const moving = drag.current; if (!moving || moving.pointer !== event.pointerId) return;
    const p = point(event); let dx = p.x - moving.x, dy = p.y - moving.y;
    if (snap && !event.ctrlKey && !event.metaKey) {
      const currentMap = getCanvasNodeMap(current.current);
      const related = Object.values(moving.metrics).filter((entry) => entry.available && currentMap[entry.id] && currentMap[moving.ids[0]] && !moving.ids.includes(entry.id) && !canvasAncestors(entry.id).some((id) => moving.ids.includes(id)) && currentMap[entry.id].parent === currentMap[moving.ids[0]].parent);
      const parent = moving.metrics[moving.ids[0]].parent;
      const snapped = canvasSnap({ ...moving.box, x: moving.box.x + dx, y: moving.box.y + dy }, [stageRect, parent, ...related], 6 / p.scale);
      dx += snapped.dx; dy += snapped.dy; setGuides({ x: snapped.guideX, y: snapped.guideY });
    } else setGuides({ x: null, y: null });
    const next = clone(moving.base);
    for (const id of moving.ids) {
      const parent = moving.metrics[id].parent;
      next.nodes[id] = { ...next.nodes[id], x: (moving.base.nodes[id]?.x || 0) + dx / parent.width, y: (moving.base.nodes[id]?.y || 0) + dy / parent.height };
    }
    replace(next, false);
  }
  // 一次完整的移动或缩放只记一个撤销点，撤销时回到按下指针前的画布。
  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    const resizingNow = resizing.current;
    if (resizingNow?.pointer === event.pointerId) {
      if (signature(resizingNow.base) !== signature(current.current)) { recordCanvasHistory(history.current, { canvas: resizingNow.base, configuration: configurationRef.current }); setDraft(clone(current.current)); }
      resizing.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); return;
    }
    const moving = drag.current; if (!moving || moving.pointer !== event.pointerId) return;
    if (signature(moving.base) !== signature(current.current)) { recordCanvasHistory(history.current, { canvas: moving.base, configuration: configurationRef.current }); setDraft(clone(current.current)); }
    drag.current = null; setGuides({ x: null, y: null });
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function align(mode: string) {
    const ids = canvasSelectionRoots(selection).filter((id) => boxes[id] && !canvasLocked(draft, id)); if (!ids.length) return;
    const target = ids.length > 1 ? union(ids.map((id) => boxes[id])) : boxes[ids[0]].parent;
    const next = clone(draft);
    for (const id of ids) {
      const box = boxes[id]; let x = 0, y = 0;
      if (mode === 'left') x = target.x - box.x;
      if (mode === 'center') x = target.x + (target.width - box.width) / 2 - box.x;
      if (mode === 'right') x = target.x + target.width - box.width - box.x;
      if (mode === 'top') y = target.y - box.y;
      if (mode === 'middle') y = target.y + (target.height - box.height) / 2 - box.y;
      if (mode === 'bottom') y = target.y + target.height - box.height - box.y;
      next.nodes[id] = { ...next.nodes[id], x: (next.nodes[id]?.x || 0) + x / box.parent.width, y: (next.nodes[id]?.y || 0) + y / box.parent.height };
    }
    replace(next);
  }
  function changeLayer(id: string, direction: number) {
    const parent = canvasNodeMap[id]?.parent;
    if (parent === undefined || canvasLocked(draft, id)) return;
    const folder = draft.groups.find(group => group.nodes.includes(id));
    const units = canvasLayerUnits(draft, parent);
    const order = folder ? units.find(unit => unit.kind === 'group' && unit.id === folder.id)?.nodes || [] : units.map(unit => unit.id);
    const index = order.indexOf(id), other = order[index - direction];
    if (!other) return;
    const targets = folder ? [other] : units.find(unit => unit.id === other)?.nodes || [];
    try { replace(canonical(reorderCanvasLayers(draft, [id], targets, direction > 0 ? 'before' : 'after'))); }
    catch (issue) { setMessage(issue instanceof Error ? issue.message : '无法调整图层顺序。'); }
  }
  // 保存当前编辑方案，服务端确认后再更新保存基线。正式输出始终跟随已启用的方案。
  function acceptSave(next: LayoutCollection, id: string, submittedVersion: number) {
    const stored = next.items.find(item => item.id === id); if (!stored || !next.workCopy || !stored.revision) throw new Error('保存响应缺少布局版本');
    collectionRequest.current++; source.current = { workCopy: next.workCopy, revision: stored.revision, id }; setSourceReady(true);
    saved.current = canonical(stored.configuration.canvas); savedConfigurationRef.current = stored.configuration; setSavedConfiguration(stored.configuration);
    layoutsRef.current = next; setLayouts(next); setEditingId(id); editingIdRef.current = id; setConflict('');
    const disposition = canvasSaveDisposition(submittedVersion, editVersion.current);
    if (disposition.replaceDraft) { current.current = saved.current; setDraft(saved.current); configurationRef.current = stored.configuration; setEditConfiguration(stored.configuration); }
    if (disposition.clearHistory) history.current = { past: [], future: [] };
    setMessage(disposition.replaceDraft ? (next.activeId === id ? '画布布局已保存，所有输出同步生效。' : '布局已保存；正式输出继续使用当前启用的布局。') : '提交的版本已保存；保存期间的新修改仍在草稿中，请再次保存。');
  }
  async function verifyResponseContext(next: LayoutCollection) {
    const latest = await api<LayoutCollection>('layouts');
    if (latest.workCopy?.token !== next.workCopy?.token || latest.workCopy?.switching) {
      layoutsRef.current = latest; setLayouts(latest);
      throw new ApiError('保存响应返回时工作副本已切换。当前草稿已保留，请确认原工作副本中的保存结果。', 409, 'WORK_COPY_CONFLICT');
    }
  }
  async function save() {
    const origin = source.current; if (!origin || busyRef.current) return;
    busyRef.current = true; setBusy(true); setMessage('');
    const pending = clone(current.current), submittedVersion = editVersion.current;
    const changes = configurationChanges(savedConfigurationRef.current, configurationRef.current);
    try {
      const next = await api<LayoutCollection>(`layouts/${encodeURIComponent(origin.id)}/save`, 'POST', { canvas: pending, configuration: changes, expectedWorkCopy: origin.workCopy.token, expectedRevision: origin.revision });
      await verifyResponseContext(next);
      if (source.current !== origin || (layoutsRef.current.workCopy && layoutsRef.current.workCopy.token !== next.workCopy?.token)) { setConflict('保存响应返回时工作副本已切换。当前草稿已保留，请确认原工作副本中的保存结果。'); return; }
      acceptSave(next, origin.id, submittedVersion);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setConflict(error.message);
      setMessage(error instanceof Error ? error.message : '保存失败');
    } finally { busyRef.current = false; setBusy(false); }
  }
  function downloadDraft() {
    const bytes = JSON.stringify({ format: 'fluent-canvas-draft', version: 1, source: source.current, layoutName: layouts.items.find(item => item.id === editingId)?.name, configuration: { ...configurationRef.current, canvas: current.current } }, null, 2);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' })), link = document.createElement('a');
    link.href = url; link.download = 'FluentStudio-画布恢复草稿.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function recoverAsNew() {
    const origin = source.current; if (!origin || busyRef.current) return;
    busyRef.current = true; setBusy(true); const submittedVersion = editVersion.current;
    const configuration = structuredClone({ ...configurationRef.current, canvas: current.current });
    try {
      const latest = await api<LayoutCollection>('layouts');
      if (!sameWorkCopyOwner(origin.workCopy, latest.workCopy)) throw new Error('请先回到草稿原来的账号和工作空间后另存；也可下载恢复草稿。');
      const next = await api<LayoutCollection & { createdId: string }>('layouts', 'POST', { name: ((layouts.items.find(item => item.id === editingId)?.name || 'UI') + ' · 恢复草稿').slice(0, 60), recoveryConfiguration: configuration, sourceScope: origin.workCopy, expectedWorkCopy: latest.workCopy?.token });
      await verifyResponseContext(next);
      acceptSave(next, next.createdId, submittedVersion);
    } catch (error) { if (error instanceof ApiError && error.status === 409) setConflict(error.message); setMessage(error instanceof Error ? error.message : '另存失败'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function importRecovery(file?: File) {
    if (!file || busyRef.current) return;
    if (dirtyRef.current && !window.confirm('导入恢复草稿会打开一个新布局。请先下载当前需要保留的草稿。继续？')) return;
    busyRef.current = true; setBusy(true);
    const submittedVersion = editVersion.current;
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error('恢复草稿不能超过 16 MB');
      const draft = JSON.parse(await file.text());
      if (draft.format !== 'fluent-canvas-draft' || draft.version !== 1 || !draft.source?.workCopy || !draft.configuration?.canvas) throw new Error('请选择完整的画布恢复草稿 JSON');
      const latest = await api<LayoutCollection>('layouts');
      if (!sameWorkCopyOwner(draft.source.workCopy, latest.workCopy)) throw new Error('请切换到恢复草稿原来的账号和工作空间后导入。');
      const next = await api<LayoutCollection & { createdId: string }>('layouts', 'POST', { name: ((draft.layoutName || 'UI') + ' · 恢复草稿').slice(0, 60), recoveryConfiguration: draft.configuration, sourceScope: draft.source.workCopy, expectedWorkCopy: latest.workCopy?.token });
      await verifyResponseContext(next);
      if (submittedVersion === editVersion.current) adoptLayout(next, next.createdId);
      else { layoutsRef.current = next; setLayouts(next); }
      setMessage('恢复草稿已另存为新布局，正式输出保持当前布局。');
    } catch (error) { if (error instanceof ApiError && error.status === 409) setConflict(error.message); setMessage(error instanceof Error ? error.message : '无法导入恢复草稿'); }
    finally { busyRef.current = false; setBusy(false); if (recoveryInput.current) recoveryInput.current.value = ''; }
  }
  async function reloadCurrent() {
    if (busyRef.current || dirtyRef.current && !window.confirm('重新加载会放弃当前草稿，请先下载需要保留的内容。继续？')) return;
    const version = editVersion.current;
    try { const latest = await api<LayoutCollection>('layouts'); if (version !== editVersion.current) return; adoptLayout(latest, latest.activeId); setMessage('已重新加载当前工作副本。'); }
    catch (error) { setMessage(error instanceof Error ? error.message : '重新加载失败'); }
  }
  function discard(collection?: unknown) {
    if (busyRef.current || dirtyRef.current && !window.confirm('放弃尚未保存的画布修改？')) return false;
    const latest = collection && typeof collection === 'object' && Array.isArray((collection as LayoutCollection).items) ? collection as LayoutCollection : layoutsRef.current;
    adoptLayout(latest, latest.items.some(item => item.id === editingIdRef.current) ? editingIdRef.current : latest.activeId);
    dirtyEvent(false); return true;
  }
  function resetAll() {
    if (!window.confirm('恢复默认 UI 布局？将移除新增元素、所有主界面自定义控件与绑定，恢复默认图层。保存后才影响正式输出，可撤销。')) return;
    recordCanvasHistory(history.current,{canvas:clone(current.current),configuration:configurationRef.current});editVersion.current++;
    const media=structuredClone(editorSettings.media);media.rules=[];delete media.pause.when;delete media.roundWin.when;
    const configuration={...configurationRef.current,studio:structuredClone(studioDefaults),logic:{version:1 as const,conditions:[]},media};configurationRef.current=configuration;setEditConfiguration(configuration);
    replace(canonical(canvasDefaults),false);setSelection([]);setMessage('已恢复默认图层并清除自定义控件；可撤销，保存 UI 后正式生效。');
  }
  function logicalPoint(event:{clientX:number;clientY:number}){const bounds=surface.current!.getBoundingClientRect();return{x:Math.max(0,Math.min(1920,(event.clientX-bounds.left)/bounds.width*1920)),y:Math.max(0,Math.min(1080,(event.clientY-bounds.top)/bounds.height*1080))};}
  function beginCurve(event:React.PointerEvent<HTMLButtonElement>,key:string){if(!selected||canvasLocked(draft,selected.id)||!boxes[selected.id])return;event.stopPropagation();event.preventDefault();curveDrag.current={id:selected.id,key,base:clone(current.current),box:boxes[selected.id],pointer:event.pointerId};event.currentTarget.setPointerCapture(event.pointerId);}
  function beginFrameResize(event:React.PointerEvent<HTMLButtonElement>){if(!selected||!value.frame||!boxes[selected.id]||canvasLocked(draft,selected.id))return;event.preventDefault();event.stopPropagation();const box=boxes[selected.id];frameDrag.current={id:selected.id,base:clone(current.current),start:logicalPoint(event),width:value.frame.width,height:value.frame.height,ratioX:box.width/value.frame.width,ratioY:box.height/value.frame.height,pointer:event.pointerId};event.currentTarget.setPointerCapture(event.pointerId);}
  function moveFrameResize(event:React.PointerEvent<HTMLButtonElement>){const moving=frameDrag.current;if(!moving||moving.pointer!==event.pointerId)return;event.stopPropagation();const point=logicalPoint(event),next=clone(current.current),frame=next.nodes[moving.id]?.frame;if(!frame)return;next.nodes[moving.id].frame={...frame,width:Math.round(Math.max(1,Math.min(3840,moving.width+(point.x-moving.start.x)/moving.ratioX))*100)/100,height:Math.round(Math.max(1,Math.min(2160,moving.height+(point.y-moving.start.y)/moving.ratioY))*100)/100};replace(next,false);}
  function endFrameResize(event:React.PointerEvent<HTMLButtonElement>){const moving=frameDrag.current;if(!moving)return;event.stopPropagation();frameDrag.current=null;if(signature(moving.base)!==signature(current.current)){recordCanvasHistory(history.current,{canvas:moving.base,configuration:configurationRef.current});setDraft(clone(current.current));}if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}
  function moveCurve(event:React.PointerEvent<HTMLButtonElement>){const moving=curveDrag.current;if(!moving||moving.pointer!==event.pointerId)return;event.stopPropagation();const point=logicalPoint(event),next=clone(current.current),element=next.elements.find(item=>item.id===moving.id);if(!element?.shape)return;element.shape={...element.shape,[moving.key+'X']:Math.round(Math.max(0,Math.min(100,(point.x-moving.box.x)/moving.box.width*100))*100)/100,[moving.key+'Y']:Math.round(Math.max(0,Math.min(100,(point.y-moving.box.y)/moving.box.height*100))*100)/100};replace(next,false);}
  function endCurve(event:React.PointerEvent<HTMLButtonElement>){const moving=curveDrag.current;if(!moving)return;event.stopPropagation();curveDrag.current=null;if(signature(moving.base)!==signature(current.current)){recordCanvasHistory(history.current,{canvas:moving.base,configuration:configurationRef.current});setDraft(clone(current.current));}if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}
  // 绘制点先求逻辑画布包围框，再把多边形顶点存成框内百分比，便于后续缩放。
  function finishShape(points:{x:number;y:number}[],type=activeToolRef.current){
    if(!type||!isCanvasShapeType(type)||points.length<2)return;
    if(type==='polygon'&&points.length<3){setMessage('多边形至少需要三个顶点。');return;}
    const minX=Math.min(...points.map(p=>p.x)),minY=Math.min(...points.map(p=>p.y)),width=Math.max(4,Math.max(...points.map(p=>p.x))-minX),height=Math.max(4,Math.max(...points.map(p=>p.y))-minY);
    const shape=type==='polygon'?{points:points.map(p=>({x:(p.x-minX)/width*100,y:(p.y-minY)/height*100}))}:type==='line'?{direction:height<8?'horizontal':width<8?'vertical':(points[1].x-points[0].x)*(points[1].y-points[0].y)<0?'diagonal-up':'diagonal-down'}:{};
    try{const element=createCanvasElement(type,{width,height,shape,...sceneScope}),next=clone(current.current);next.elements.push(element);next.nodes[element.id]={x:minX/1920,y:minY/1080,z:150};replace(next);setSelection([element.id]);setRightTab('properties');setActiveTool(null);setDrawing(null);setPolygonPoints([]);setMessage('图形已绘制。右侧“属性”可调整边框、填充、线宽及形状。');}catch(error){setMessage(error instanceof Error?error.message:'无法绘制图形');}
  }
  function drawDown(event:React.PointerEvent<HTMLDivElement>){
    if(!activeToolRef.current){beginDrag(event);return;}if(event.button!==0)return;event.preventDefault();const point=logicalPoint(event);
    if(activeToolRef.current==='polygon'){const points=polygonRef.current;if(points.length<64&&(!points.length||Math.hypot(points.at(-1)!.x-point.x,points.at(-1)!.y-point.y)>2))setPolygonPoints([...points,point]);return;}
    const next={start:point,end:point};drawingRef.current=next;setDrawing(next);event.currentTarget.setPointerCapture(event.pointerId);
  }
  function drawMove(event:React.PointerEvent<HTMLDivElement>){if(!activeToolRef.current){moveDrag(event);return;}const point=logicalPoint(event);if(activeToolRef.current==='polygon'){setPolygonHover(point);return;}if(drawingRef.current){const next={...drawingRef.current,end:point};drawingRef.current=next;setDrawing(next);}}
  function drawUp(event:React.PointerEvent<HTMLDivElement>){if(!activeToolRef.current){endDrag(event);return;}if(activeToolRef.current==='polygon')return;const pending=drawingRef.current;if(pending&&Math.hypot(pending.end.x-pending.start.x,pending.end.y-pending.start.y)>4)finishShape([pending.start,pending.end]);setDrawing(null);drawingRef.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(!activeToolRef.current||(event.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]'))return;if(event.key==='Escape'){event.preventDefault();setActiveTool(null);setDrawing(null);setPolygonPoints([]);}if(event.key==='Enter'&&activeToolRef.current==='polygon'){event.preventDefault();finishShape(polygonRef.current);}if(event.key==='Backspace'&&activeToolRef.current==='polygon'){event.preventDefault();setPolygonPoints(points=>points.slice(0,-1));}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);});
  function toggleExpanded(id: string) { setExpanded((previous) => { const next = new Set(previous); next.has(id) ? next.delete(id) : next.add(id); return next; }); }
  return <section className="canvas-editor" data-tour="canvas-editor" aria-label="画布布局编辑器">
    <header className="canvas-toolbar"><div><b>画布设计</b><small>{dirty?'未保存的设计':'已保存'}</small></div><span className="canvas-layout-current">{layouts.items.find(item=>item.id===editingId)?.name}</span><button type="button" onClick={()=>{setShowLayouts(!showLayouts);setShowFields(false);setShowLogic(false);setShowMedia(false);}}>UI 方案</button><button type="button" onClick={()=>{setShowFields(!showFields);setShowLayouts(false);setShowLogic(false);setShowMedia(false);}}>主界面控件</button><button type="button" onClick={()=>{setShowLogic(!showLogic);setShowMedia(false);setShowFields(false);setShowLayouts(false);}}>联动规则</button><button type="button" onClick={()=>{setShowMedia(!showMedia);setShowLogic(false);setShowFields(false);setShowLayouts(false);}}>音频</button><select aria-label="预览场景" value={scene} onChange={event=>setScene(event.target.value)}>{scenes.map(([value,name])=><option key={value} value={value}>{name}</option>)}</select><label className="canvas-snap"><input type="checkbox" checked={snap} onChange={event=>setSnap(event.target.checked)}/>吸附</label><button type="button" aria-label="撤销" disabled={!history.current.past.length} onClick={undo}><Undo2 size={15}/></button><button type="button" aria-label="重做" disabled={!history.current.future.length} onClick={redo}><Redo2 size={15}/></button><button type="button" disabled={busy} onClick={()=>recoveryInput.current?.click()}>导入恢复草稿</button><span className="canvas-toolbar-spacer"/><button type="button" onClick={()=>void fullscreen()}>全屏</button><button type="button" disabled={busy} onClick={resetAll}><RotateCcw size={13}/>恢复默认</button><button type="button" disabled={!dirty||busy} onClick={discard}>取消修改</button><button type="button" className="canvas-save" disabled={!dirty||busy||!sourceReady||!!conflict} onClick={()=>void save()}><Save size={13}/>{busy?'保存中…':'保存 UI'}</button><button type="button" aria-label="关闭画布编辑器" onClick={()=>{if(discard())context.setTab('overview');}}><X size={18}/></button></header>
    <input ref={recoveryInput} type="file" accept=".json,application/json" aria-label="选择画布恢复草稿" hidden onChange={event=>void importRecovery(event.target.files?.[0])}/>
    {conflict && <div role="alert" className="canvas-conflict"><p>{conflict}</p><button type="button" onClick={downloadDraft}>下载恢复草稿</button><button type="button" disabled={busy||!sourceReady} onClick={()=>void recoverAsNew()}>在原工作副本另存</button><button type="button" disabled={busy} onClick={()=>void reloadCurrent()}>重新加载当前工作副本</button></div>}
    <div className="canvas-toolbar canvas-scene-tools">
      <button type="button" aria-expanded={manageScenes} onClick={()=>setManageScenes(!manageScenes)}>场景管理</button>
      {manageScenes && <form onSubmit={event=>{event.preventDefault();editScene('add');}}>
        <Input aria-label="场景名称" maxLength={32} placeholder={customScene?.name || '自定义场景名称'} value={sceneName} onChange={event=>setSceneName(event.target.value)}/>
        <button type="submit" disabled={!sceneName.trim() || customScenes.length>=12}>新建场景</button>
        {customScene && <><button type="button" disabled={!sceneName.trim()} onClick={()=>editScene('rename')}>重命名当前场景</button><button type="button" onClick={()=>editScene('remove')}>删除当前场景</button></>}
      </form>}
    </div>
    <div className="canvas-workbench">
    <StudioToolPanel id="tools" title="工具" side="left" mode={toolsMode} onModeChange={setToolsMode} width={96}><nav className="canvas-tool-palette" aria-label="设计工具"><button type="button" aria-pressed={!activeTool} onClick={()=>{setActiveTool(null);setDrawing(null);setPolygonPoints([]);}}><b>↖</b><span>选择</span></button>{[['text','T','文字'],['image','▧','图片'],['line','╱','直线'],['rectangle','▭','边框'],['ellipse','◯','椭圆'],['polygon','⬠','多边形'],['curve','∿','曲线'],['gsi','{ }','GSI'],['steam-image','▣','选手图像']].map(([type,icon,label])=><button type="button" key={type} aria-label={'新增'+label} aria-pressed={activeTool===type} onClick={()=>addElement(type)}><b>{icon}</b><span>{label}</span></button>)}<hr/><button type="button" onClick={()=>{setShowFields(true);setShowLayouts(false);setShowLogic(false);setShowMedia(false);}}><b>⌘</b><span>主界面控件</span></button></nav></StudioToolPanel>
    <div className="canvas-workspace" ref={workspace}><div className="canvas-viewport" ref={surface} data-zoom={view.zoom}
      style={{ width: 'calc(min(100cqw, 100cqh * 16 / 9) * ' + view.zoom / 100 + ')', translate: view.x * 100 + '% ' + view.y * 100 + '%' }} onPointerDown={drawDown} onPointerMove={drawMove} onPointerUp={drawUp} onPointerCancel={event=>{if(activeTool){setDrawing(null);drawingRef.current=null;}else endDrag(event);}} onDoubleClick={()=>{if(activeTool==='polygon')finishShape(polygonRef.current);}} onContextMenu={contextMenu}>
      <iframe ref={frame} src="/preview?editor=1" title="画布实时预览" onLoad={attachPreview} />
      <div className="canvas-hit-surface" />
      {selectedElement?.type==='curve'&&selectedElement.shape&&selected&&boxes[selected.id]?.available&&!canvasLocked(draft,selected.id)&&!activeTool&&(()=>{const box=boxes[selected.id],shape=selectedElement.shape;const p=(key:string)=>({x:box.x+box.width*Number(shape[(key+'X') as keyof typeof shape])/100,y:box.y+box.height*Number(shape[(key+'Y') as keyof typeof shape])/100});const start=p('start'),end=p('end'),a=p('control1'),b=p('control2');return <><svg className="canvas-curve-guides" viewBox="0 0 1920 1080"><line x1={start.x} y1={start.y} x2={a.x} y2={a.y}/><line x1={end.x} y1={end.y} x2={b.x} y2={b.y}/></svg>{[['start','曲线起点'],['control1','曲线控制点一'],['control2','曲线控制点二'],['end','曲线终点']].map(([key,label])=>{const point=p(key);return <button type="button" key={key} className={'canvas-curve-handle '+(key.startsWith('control')?'control':'')} aria-label={label} title={label+'：拖动调整'} style={{left:point.x/19.2+'%',top:point.y/10.8+'%'}} onPointerDown={event=>beginCurve(event,key)} onPointerMove={moveCurve} onPointerUp={endCurve} onPointerCancel={endCurve}/>;})}</>;})()}
      {activeTool&&<svg className="canvas-drawing-preview" viewBox="0 0 1920 1080">{drawing&&(activeTool==='line'||activeTool==='curve'?<line x1={drawing.start.x} y1={drawing.start.y} x2={drawing.end.x} y2={drawing.end.y}/>:activeTool==='ellipse'?<ellipse cx={(drawing.start.x+drawing.end.x)/2} cy={(drawing.start.y+drawing.end.y)/2} rx={Math.abs(drawing.end.x-drawing.start.x)/2} ry={Math.abs(drawing.end.y-drawing.start.y)/2}/>:<rect x={Math.min(drawing.start.x,drawing.end.x)} y={Math.min(drawing.start.y,drawing.end.y)} width={Math.abs(drawing.end.x-drawing.start.x)} height={Math.abs(drawing.end.y-drawing.start.y)}/>)}{activeTool==='polygon'&&<><polyline points={[...polygonPoints,...(polygonHover?[polygonHover]:[])].map(point=>point.x+','+point.y).join(' ')}/>{polygonPoints.map((point,index)=><circle key={index} cx={point.x} cy={point.y} r={5}/>)}</>}</svg>}
      {selection.map((id) => canvasNodeMap[id] && boxes[id]?.available && <div key={id} className={`canvas-selection ${canvasLocked(draft, id) ? 'locked' : ''}`} style={{ left: `${boxes[id].x / 19.2}%`, top: `${boxes[id].y / 10.8}%`, width: `${boxes[id].width / 19.2}%`, height: `${boxes[id].height / 10.8}%` }}><span>{canvasNodeMap[id].name}</span>{selection.length === 1 && !canvasLocked(draft, id) ? ['nw', 'ne', 'sw', 'se'].map((corner) => <button key={corner} type="button" className={`canvas-resize-handle ${corner}${selectedIsText && corner === 'se' ? ' canvas-frame-resize-handle' : ''}`} aria-label={selectedIsText && corner === 'se' ? '调整文字区域大小' : `${isTextNode(id)?'调整文字框':'缩放'} ${corner}`} title={isTextNode(id)?'拖动改变文字框大小，Alt 拖动缩放文字':'拖动缩放'} onPointerDown={(event) => beginResize(event, id, corner)} />) : <><i /><i /><i /><i /></>}</div>)}
      {guides.x !== null && <div className="canvas-guide vertical" style={{ left: `${guides.x / 19.2}%` }} />}{guides.y !== null && <div className="canvas-guide horizontal" style={{ top: `${guides.y / 10.8}%` }} />}
      {!ready && <div className="canvas-loading">正在连接预览…</div>}
    </div></div>
    <StudioToolPanel id="inspector" title="图层与属性" side="right" mode={inspectorMode} onModeChange={setInspectorMode} width={324}>
    {panelOpen && <aside ref={panel} className="canvas-layers-panel canvas-inspector-content">
      <header className="canvas-panel-handle"><b>{selected?.name||'未选择图层'}</b><small>{selection.length} 项选中</small></header><div className="canvas-panel-tabs" role="tablist" aria-label="图层与属性"><button type="button" role="tab" aria-selected={rightTab==='layers'} onClick={()=>setRightTab('layers')}>图层</button><button type="button" role="tab" aria-selected={rightTab==='properties'} onClick={()=>setRightTab('properties')}>属性</button></div><div className="canvas-layer-list-content" hidden={rightTab!=='layers'}><Input className="canvas-layer-search" aria-label="搜索图层" placeholder="搜索名称 / 类型 / 来源 / 字段" value={search} onChange={(event) => setSearch(event.target.value)} /><div className="canvas-layer-filters" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, padding: '8px 10px 0' }}><select aria-label="筛选图层类型" value={kindFilter} onChange={(event) => setKindFilter(event.target.value)} style={{ width: '100%', padding: 5, background: 'var(--client-input-bg, #111715)', color: 'var(--client-text, #bfd0b1)', border: '1px solid var(--client-line, #3c4933)', fontSize: 10 }}><option value="all">全部类型</option>{Object.entries(canvasKindLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select><select aria-label="筛选图层来源" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} style={{ width: '100%', padding: 5, background: 'var(--client-input-bg, #111715)', color: 'var(--client-text, #bfd0b1)', border: '1px solid var(--client-line, #3c4933)', fontSize: 10 }}><option value="all">全部来源</option>{Object.entries(canvasSourceLabels).map(([source, label]) => <option key={source} value={source}>{label}</option>)}</select></div><div className="canvas-layer-actions"><button type="button" disabled={selection.length !== 1} aria-label="图层上移" onClick={() => changeLayer(selection[0], 1)}><ArrowUp size={13} /></button><button type="button" disabled={selection.length !== 1} aria-label="图层下移" onClick={() => changeLayer(selection[0], -1)}><ArrowDown size={13} /></button><button type="button" disabled={!selection.length} onClick={resetPosition}>重置位置</button><button type="button" aria-label="删除选中元素" disabled={!selection.some((id) => !canvasLocked(draft, id) && !canvasDeleted(draft, id))} onClick={deleteSelected}><Trash2 size={13} /></button><button type="button" disabled={!dirty} onClick={discard}>取消修改</button></div><label className="canvas-show-deleted" style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '2px 10px 8px', fontSize: 10, color: 'var(--nx-muted)' }}><input type="checkbox" checked={showDeleted} onChange={(event) => setShowDeleted(event.target.checked)} />显示已删除图层</label><CanvasLayersTree config={draft} selection={selection} expanded={expanded} filtered={!!search || kindFilter !== 'all' || sourceFilter !== 'all'} showDeleted={showDeleted} previewDocument={frame.current?.contentDocument} matches={matchesEntry} available={id => !!boxes[id]?.available} onChange={next => replace(next)} onSelection={setSelection} onChoose={choose} onExpand={toggleExpanded} onContextMenu={(id, x, y) => { if (!selection.includes(id)) { selectionRef.current = [id]; setSelection([id]); } setMenu({ x, y }); }} onMessage={setMessage}/></div><div className="canvas-inspector" hidden={rightTab!=='properties'}><div className="canvas-align-actions">{[['left', '左'], ['center', '水平居中'], ['right', '右'], ['top', '顶'], ['middle', '垂直居中'], ['bottom', '底']].map(([mode, label]) => <button type="button" key={mode} aria-label={`对齐 ${label}`} disabled={!selection.length} onClick={() => align(mode)}>{label}</button>)}</div>{selected && <><strong>{selected.name}</strong>{(selected.text||selected.kind.includes('image')||selectedElement?.type==='setting')&&<button type="button" className="canvas-link-control" onClick={()=>{setShowFields(true);setShowLayouts(false);setShowLogic(false);setShowMedia(false);const binding=value.binding;setFocusedSource(binding?.source==='custom'?{fieldId:binding.fieldId}:binding?.source==='setting'?{settingPath:binding.path}:null);}}>关联主界面输入…</button>}<details className="canvas-node-metadata"><summary>图层信息与数据来源</summary><div style={{ margin: '8px 0 12px', padding: 8, background: 'var(--client-control-bg, #121a14)', borderRadius: 4, fontSize: 10, lineHeight: 1.7 }}><div style={{ display: 'flex', gap: 8, color: 'var(--nx-text-soft)' }}><span>{kindLabel(selected.kind)}</span><span>来源：{sourceLabel(selected.source)}</span></div><code style={{ display: 'block', marginTop: 6, fontSize: 9, color: 'var(--nx-text-soft)', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{selected.binding}</code><p style={{ margin: '6px 0 0', color: 'var(--nx-muted)' }}>{selected.description}</p></div></details><div className="canvas-position-fields"><label>X %<Input aria-label="相对父层 X 百分比" type="number" step="0.1" min="-500" max="500" value={Number(((value.x || 0) * 100).toFixed(4))} disabled={canvasLocked(draft, selected.id)} onChange={(event) => change([selected.id], { x: Number(event.target.value) / 100 })} /></label><label>Y %<Input aria-label="相对父层 Y 百分比" type="number" step="0.1" min="-500" max="500" value={Number(((value.y || 0) * 100).toFixed(4))} disabled={canvasLocked(draft, selected.id)} onChange={(event) => change([selected.id], { y: Number(event.target.value) / 100 })} /></label><label>缩放 %<Input aria-label="元素缩放百分比" type="number" step="1" min="10" max="500" value={Number(((value.scale || 1) * 100).toFixed(2))} disabled={canvasLocked(draft, selected.id)} onChange={(event) => change([selected.id], { scale: Math.max(0.1, Math.min(5, Number(event.target.value) / 100)) })} /></label><label>层级<Input aria-label="图层层级" type="number" step="1" min="-10000" max="10000" value={value.z ?? getCanvasDefaultZ(selected.id)} onChange={(event) => change([selected.id], { z: Number(event.target.value) })} /></label></div>{selected.text && <div className="canvas-text-fields"><label>前缀<Input aria-label="文字前缀" maxLength={80} value={value.prefix || ''} onChange={(event) => change([selected.id], { prefix: event.target.value })} /></label><label>自定义文字<Input aria-label="自定义文字" maxLength={200} placeholder="留空保留比赛实时数据" value={value.text || ''} onChange={(event) => change([selected.id], { text: event.target.value })} /></label><label>后缀<Input aria-label="文字后缀" maxLength={80} value={value.suffix || ''} onChange={(event) => change([selected.id], { suffix: event.target.value })} /></label></div>}<CanvasLogicEditor nodeId={selected.id} nodeName={selected.name} value={value.logic} settings={editorSettings} onChange={logic=>change([selected.id],{logic})} onSettingsChange={editSettings} onMessage={setMessage}/>{selectedIsText&&<CanvasTextFrameProperties frame={value.frame} defaultWidth={(boxes[selected.id]?.width||180)/(value.scale||1)} defaultHeight={(boxes[selected.id]?.height||28)/(value.scale||1)} disabled={canvasLocked(draft,selected.id)} onChange={frame=>change([selected.id],{frame})}/>}
{!selectedElement && <CanvasBuiltinProperties settings={editorSettings} node={selected} value={value} onChange={(patch) => change([selected.id], patch)} onOpenCustomization={openCustomization} disabled={canvasLocked(draft, selected.id)} />}{selectedElement && <CanvasElementProperties settings={editorSettings} element={selectedIsText&&value.frame?{...selectedElement,width:value.frame.width,height:value.frame.height}:selectedElement} onChange={editElement} onRemove={() => removeElement(selectedElement.id)} disabled={canvasLocked(draft, selected.id)} />}<button type="button" className="canvas-css-action" disabled={canvasLocked(draft, selected.id)} onClick={editCss}>编辑元素 CSS</button></>}</div></aside>}
    </StudioToolPanel></div>
    {showFields && <div className="canvas-workflow-drawer"><header><strong>主界面输入 → 画面内容</strong><button type="button" aria-label="关闭主界面控件" onClick={()=>setShowFields(false)}><X size={16}/></button></header><StudioFieldsEditor studio={editorSettings.studio || studioDefaults} settings={editorSettings} onChange={editStudio} onMessage={setMessage} onAddElement={addSettingElement} focusedSource={focusedSource} selectedNode={selected?{id:selected.id,name:selected.name,kind:selected.kind,text:!!selected.text,locked:canvasLocked(draft,selected.id)}:undefined} onBindSelected={bindSelected} onSelectNode={id=>{setSelection([id]);setRightTab('properties');}} onPreviewPage={setPreviewPage}/></div>}
    {showLayouts && <div className="canvas-schemes-drawer"><header><strong>UI 方案</strong><button type="button" aria-label="关闭UI方案" onClick={()=>setShowLayouts(false)}><X size={16}/></button></header><CanvasLayouts library={layouts} editingId={editingId} dirty={dirty} busy={busy} onLibrary={receiveLayouts} onEdit={editLayout} onMessage={setMessage}/></div>}
    {showLogic&&<div className="canvas-workflow-drawer"><header><strong>开关与判断条件</strong><button type="button" aria-label="关闭联动规则" onClick={()=>setShowLogic(false)}><X size={16}/></button></header><CanvasLogicEditor settings={editorSettings} onSettingsChange={editSettings} onMessage={setMessage}/></div>}
    {showMedia&&<div className="canvas-workflow-drawer canvas-media-drawer"><header><strong>音频与 GSI 媒体控制</strong><button type="button" aria-label="关闭音频设置" onClick={()=>setShowMedia(false)}><X size={16}/></button></header><MediaSettings settings={editorSettings} onChange={patch => editSettings(patch, true)}/></div>}
    <footer className="canvas-status"><span>1920 × 1080 · 16:9</span><span className="canvas-zoom-readout" aria-label="缩放"><Mouse size={12} aria-hidden="true"/> <b>{view.zoom}%</b></span><button type="button" className="canvas-view-reset" title="100%" aria-label="100%" disabled={view.zoom===100&&view.x===0&&view.y===0} onClick={()=>setView({zoom:100,x:0,y:0})}><Maximize2 size={11}/></button>{view.zoom>100&&<span className="canvas-pan-hint"><MoveVertical size={12}/><MoveHorizontal size={12}/></span>}{activeTool&&<b>{activeTool==='polygon'?'逐点单击绘制 · Enter / 双击完成 · Backspace 删点 · Esc 取消':'拖动绘制图形 · Esc 取消'}</b>}<span>拖动移动 · Shift 多选 / 10px · Alt 选父层 · Ctrl 临时关闭吸附 · 右键重置</span>{message && <span role="status"><Check size={11} />{message}</span>}</footer>
    {menu && <div className="canvas-context-menu" style={{ left: Math.min(menu.x, window.innerWidth - 190), top: Math.min(menu.y, window.innerHeight - 70) }}><button type="button" onClick={resetPosition}>重置为父层默认位置</button><button type="button" onClick={resetTransform}>重置位置与缩放</button><button type="button" disabled={!selection.some((id) => !canvasLocked(draft, id) && !canvasDeleted(draft, id))} onClick={deleteSelected}>删除选中元素</button><button type="button" disabled={!selection.some((id) => canvasDeleted(draft, id))} onClick={() => restoreSelected()}>恢复已删除图层</button><button type="button" disabled={selection.length !== 1 || canvasLocked(draft, selection[0])} onClick={editCss}>编辑元素 CSS</button><button type="button" onClick={() => setMenu(null)}>取消</button></div>}
    {previewPage&&<div className="canvas-page-preview-backdrop" role="dialog" aria-label="主界面控件预览"><section><header><div><b>{studioSectionNames[previewPage]}</b><p>保存 UI 后，这些输入将出现在该页面；此处预览不修改数据。</p></div><button type="button" onClick={()=>setPreviewPage(null)} aria-label="关闭页面预览"><X size={20}/></button></header><StudioPageSlots section={previewPage} settings={editorSettings} preview>{Array.from({length:4},(_,index)=><div className="canvas-preview-original" key={index}>原页面卡片 {index+1}</div>)}</StudioPageSlots></section></div>}
    {cssNode && <CanvasCssEditor name={cssNode.name} value={draft.nodes[cssNode.id]?.css || ''} originalCss={cssNode.originalCss} onChange={(css) => change([cssNode.id], { css })} onClose={() => setCssNode(null)} />}
  </section>;
}
