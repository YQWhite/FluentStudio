import { createElement, memo, useEffect, type CSSProperties, type SVGProps } from "react";
import { canvasElementText, canvasElementBinding, resolveCanvasBinding, isCanvasAssetPath, canvasFontFamily, canvasFontFaceName, canvasShapeGeometry, isCanvasShapeType, type CustomCanvasElement } from "../../shared/canvas-elements.mjs";
import { gsiFromMatch } from "../../shared/gsi-fields.mjs";
import { useGsi, useMatch, useSettings } from "../state/store";
import { resolveCanvasPlayerImage } from "../../shared/canvas-player-images.mjs";

const fonts = new Map<string, Promise<void>>();
export const CanvasShapeSvg = memo(function CanvasShapeSvg({ element }: { element: CustomCanvasElement }) {
  const geometry = canvasShapeGeometry(element);
  return geometry ? <svg xmlns="http://www.w3.org/2000/svg" data-canvas-shape={element.type} viewBox={geometry.viewBox} width="100%" height="100%" preserveAspectRatio="none" aria-label={element.name} role="img" focusable="false" style={{ display: 'block', overflow: 'hidden' }}>{createElement<SVGProps<SVGElement>>(geometry.tag, geometry.attributes as SVGProps<SVGElement>)}</svg> : null;
});
// 同一字体素材复用在途或已完成的加载任务。失败时清除缓存，允许后续渲染重试。
function loadFont(asset: string) {
  if (fonts.has(asset)) return;
  const face = new FontFace(canvasFontFaceName(asset), `url("${asset}")`, { display: 'swap' });
  const promise = face.load().then((loaded) => { document.fonts.add(loaded); }).catch(() => { fonts.delete(asset); });
  fonts.set(asset, promise);
}
// 编辑器预览使用模拟比赛帧派生的 GSI 值。未指定场景的旧元素仅在非独立、非自定义场景兼容显示。
export const CustomCanvasElements = memo(function CustomCanvasElements({ canvas, scene = 'game', standalone = false }: { canvas: { elements?: CustomCanvasElement[]; nodes?: Record<string, { typography?: { fontAsset?: string } }> }; scene?: string; standalone?: boolean }) {
  const raw = useGsi(), match = useMatch(), settings = useSettings();
  useEffect(() => {
    const assets = new Set([...(canvas.elements || []).map((element) => element.fontAsset), ...Object.values(canvas.nodes || {}).map((node) => node.typography?.fontAsset)]);
    for (const asset of assets) if (asset) loadFont(asset);
  }, [canvas]);
  const editor = location.pathname === "/preview" && new URLSearchParams(location.search).get("editor") === "1";
  const source = editor ? gsiFromMatch(match) : raw;
  return <>{(canvas.elements || []).filter((element) => element.scene === scene || (!standalone && !element.scene && !scene.startsWith('scene_'))).map((element) => {
    const bound = element.type === 'setting' ? resolveCanvasBinding(settings,canvasElementBinding(element)) : undefined;
    const imageMode = ['image','steam-image'].includes(element.type) || (element.type === 'setting' && bound?.type === 'image');
    const image = element.type === 'steam-image' ? resolveCanvasPlayerImage(element, settings, match) : { src: element.type === 'setting' ? (typeof bound?.value === 'string' && isCanvasAssetPath(bound.value) ? bound.value : '') : element.asset, steamId: '', name: '' };
    const style: CSSProperties = {
      position: "absolute", left: 0, top: 0, width: element.width, height: element.height,
      boxSizing: "border-box", padding: element.padding, margin: 0, overflow: "hidden",
      fontFamily: canvasFontFamily(element), fontSize: element.fontSize, fontWeight: element.fontWeight,
      fontStyle: element.italic ? "italic" : "normal", textDecoration: element.underline ? "underline" : "none",
      color: element.color, backgroundColor: element.background, textAlign: element.align,
      lineHeight: element.lineHeight, letterSpacing: element.letterSpacing,
      whiteSpace: "pre-wrap", overflowWrap: "anywhere", pointerEvents: "none",
      ...(element.opacity === undefined ? {} : { opacity: element.opacity }),
    };
    return <div key={element.id} data-ui-node={element.id} data-element-type={element.type} data-steamid={image.steamId || undefined} className="custom-canvas-element" style={style}>
      {isCanvasShapeType(element.type) ? <CanvasShapeSvg element={element}/> : imageMode ? image.src && <img src={image.src} alt={element.name} draggable={false} style={{ display: "block", width: "100%", height: "100%", objectFit: element.objectFit }} /> : canvasElementText(element, source, settings)}
    </div>;
  })}</>;
});
export default CustomCanvasElements;
