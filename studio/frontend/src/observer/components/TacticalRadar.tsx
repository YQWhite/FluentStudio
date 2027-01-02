import React, { useRef, useState } from "react";
import type {
  CameraPose,
  CinematicPreset,
  MapMeta,
  MovementMode,
  PlayerPrediction,
  PredictedPos,
  TrajectoryPoint,
  Waypoint,
} from "../types";

// 地图底图的坐标基准是 1024，SVG 的坐标基准是 1000。楼层偏移按高度区间应用。
export function projectToRadar(
  x: number,
  y: number,
  z: number,
  meta?: MapMeta
): [number, number] {
  if (!meta) return [500, 500];
  const split = meta.splits?.find((s) => z < s.bounds.top && z >= s.bounds.bottom);
  const nx =
    (x + meta.offset.x) / meta.resolution / 1024 + (split?.offset.x || 0) / 100;
  const ny =
    1 -
    (y + meta.offset.y) / meta.resolution / 1024 -
    (split?.offset.y || 0) / 100;
  return [nx * 1000, ny * 1000];
}

// 编辑时按主层坐标系反算 XY，高度由调用方提供，缺省为 20。
export function unprojectFromRadar(
  nx01: number,
  ny01: number,
  meta?: MapMeta,
  z = 20
): { x: number; y: number; z: number } {
  if (!meta) return { x: 0, y: 0, z };
  return {
    x: Math.round(nx01 * 1024 * meta.resolution - meta.offset.x),
    y: Math.round((1 - ny01) * 1024 * meta.resolution - meta.offset.y),
    z,
  };
}

function worldDistToSvg(distWorld: number, meta?: MapMeta): number {
  if (!meta) return distWorld * 0.2;
  return ((distWorld / meta.resolution) / 1024) * 1000;
}

interface HeadingIndicator {
  center: [number, number, number];
  headingDeg: number;
  headingTolerance: number;
  mode: MovementMode;
}

interface CameraPathOverlay {
  id: string;
  name: string;
  weight: number;
  selected?: boolean;
  waypoints: Waypoint[];
}

export interface PlayerMatchOverlay {
  matched: boolean;
  shortTag?: string;
  dist?: number;
}

interface TacticalRadarProps {
  mapName: string;
  mapMeta?: MapMeta;
  players?: Array<{
    steamid: string;
    name: string;
    team: "CT" | "T";
    alive: boolean;
    x: number;
    y: number;
    z: number;
    yaw: number;
  }>;
  predictions?: PlayerPrediction[];
  predictedPositions?: PredictedPos[];
  observedSteamId?: string;
  cinematics?: CinematicPreset[];
  selectedZoneId?: string;
  movementPath?: TrajectoryPoint[];
  corridorRadius?: number;
  corridorColor?: string;
  corridorToleranceDeg?: number;
  headingIndicator?: HeadingIndicator;
  chainPreviewZone?: { center: [number, number, number]; radius: number; label: string } | null;
  chainLink?: { from: [number, number, number]; to: [number, number, number]; label?: string } | null;
  playerMatchMap?: Record<string, PlayerMatchOverlay>;
  cameraPaths?: CameraPathOverlay[];
  waypoints?: Waypoint[];
  activeCameraPose?: CameraPose | null;
  activeTrajectoryWaypoints?: Waypoint[];
  interactiveCenter?: [number, number, number] | null;
  interactiveRadius?: number;
  onMapClick?: (world: { x: number; y: number; z: number }) => void;
  onDragCenter?: (world: { x: number; y: number; z: number }) => void;
  onDragRadius?: (newRadius: number) => void;
  onDragHeading?: (newHeadingDeg: number) => void;
  onDragTrajectoryPoint?: (index: number, world: { x: number; y: number; z: number }) => void;
  onRemoveTrajectoryPoint?: (index: number) => void;
}

function teamStroke(team?: string): { stroke: string; fill: string } {
  if (team === "T") return { stroke: "#f6b33d", fill: "#f6b33d14" };
  if (team === "CT") return { stroke: "#5eb2ff", fill: "#5eb2ff14" };
  return { stroke: "#dfff00", fill: "#dfff0010" };
}

type DragTarget =
  | { kind: "center" }
  | { kind: "radius" }
  | { kind: "heading" }
  | { kind: "traj"; index: number };

type DragState = DragTarget & {
  startX: number;
  startY: number;
  moved: boolean;
};

export const TacticalRadar: React.FC<TacticalRadarProps> = ({
  mapName,
  mapMeta,
  players = [],
  predictions = [],
  predictedPositions = [],
  observedSteamId,
  cinematics = [],
  selectedZoneId,
  movementPath = [],
  corridorRadius = 260,
  corridorColor = "#f6b33d",
  corridorToleranceDeg,
  headingIndicator,
  chainPreviewZone = null,
  chainLink = null,
  playerMatchMap = {},
  cameraPaths = [],
  waypoints = [],
  activeCameraPose,
  activeTrajectoryWaypoints = [],
  interactiveCenter = null,
  interactiveRadius = 440,
  onMapClick,
  onDragCenter,
  onDragRadius,
  onDragHeading,
  onDragTrajectoryPoint,
  onRemoveTrajectoryPoint,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressNextClickRef = useRef(false);
  const [draggingKind, setDraggingKind] = useState<string | null>(null);

  const predMap = new Map(predictions.map((p) => [p.steamid, p]));
  const trajMap = new Map(predictedPositions.map((p) => [p.steamid, p]));
  const mapCinematics = cinematics.filter((c) => c.map === mapName && (c.enabled || c.id === selectedZoneId));

  const clientToWorld = (clientX: number, clientY: number) => {
    if (!svgRef.current || !mapMeta) return null;
    const rect = svgRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      nx,
      ny,
      svgX: nx * 1000,
      svgY: ny * 1000,
      world: unprojectFromRadar(nx, ny, mapMeta),
    };
  };

  const beginDrag = (e: React.PointerEvent, state: DragTarget) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {}
    dragRef.current = {
      ...state,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    } as DragState;
    setDraggingKind(state.kind);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || !mapMeta) return;
    if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 3) {
      drag.moved = true;
    }
    const pos = clientToWorld(e.clientX, e.clientY);
    if (!pos) return;

    if (drag.kind === "center" && onDragCenter) {
      onDragCenter(pos.world);
    } else if (drag.kind === "radius" && onDragRadius && interactiveCenter) {
      const rawR = Math.hypot(pos.world.x - interactiveCenter[0], pos.world.y - interactiveCenter[1]);
      const snapped = Math.max(120, Math.min(1400, Math.round(rawR / 10) * 10));
      onDragRadius(snapped);
    } else if (drag.kind === "heading" && onDragHeading && headingIndicator) {
      const [hx, hy] = projectToRadar(
        headingIndicator.center[0],
        headingIndicator.center[1],
        headingIndicator.center[2],
        mapMeta
      );
      const dx = pos.svgX - hx;
      const dy = pos.svgY - hy;
      if (Math.hypot(dx, dy) > 8) {
        const deg = Math.round((Math.atan2(-dy, dx) * 180) / Math.PI);
        onDragHeading(deg);
      }
    } else if (drag.kind === "traj" && onDragTrajectoryPoint) {
      onDragTrajectoryPoint(drag.index, pos.world);
    }
  };

  // 拖动越过阈值后，拦下释放指针产生的点击，避免误触地图上的新增操作。
  const finishDrag = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    if (dragRef.current.moved) {
      suppressNextClickRef.current = true;
    }
    dragRef.current = null;
    setDraggingKind(null);
    try {
      svgRef.current?.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (!onMapClick || !mapMeta) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    onMapClick(unprojectFromRadar(nx, ny, mapMeta));
  };

  // Movement trajectory polyline points & true-scale corridor width
  const movePts = movementPath.map((pt) => projectToRadar(pt[0], pt[1], pt[2] ?? 20, mapMeta));
  const moveStr = movePts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
  const corridorHalfPx = worldDistToSvg(corridorRadius, mapMeta);
  const corridorStrokePx = Math.max(10, corridorHalfPx * 2);

  // Heading cone sector + draggable arrow handle
  let coneNode = null;
  if (headingIndicator && headingIndicator.mode !== "any") {
    const [hx, hy] = projectToRadar(
      headingIndicator.center[0],
      headingIndicator.center[1],
      headingIndicator.center[2],
      mapMeta
    );
    const tol = Math.min(175, Math.max(5, headingIndicator.headingTolerance ?? 60));
    const midA = (-headingIndicator.headingDeg * Math.PI) / 180;
    const arrowLen = 122;
    const mx = hx + Math.cos(midA) * arrowLen;
    const my = hy + Math.sin(midA) * arrowLen;

    if (headingIndicator.headingTolerance < 179 && (headingIndicator.mode === "directional" || headingIndicator.mode === "trajectory" || tol < 175)) {
      const coneLen = 112;
      const a1 = (-(headingIndicator.headingDeg + tol) * Math.PI) / 180;
      const a2 = (-(headingIndicator.headingDeg - tol) * Math.PI) / 180;
      const x1 = hx + Math.cos(a1) * coneLen;
      const y1 = hy + Math.sin(a1) * coneLen;
      const x2 = hx + Math.cos(a2) * coneLen;
      const y2 = hy + Math.sin(a2) * coneLen;
      const largeArc = tol * 2 > 180 ? 1 : 0;
      const coneStroke = corridorColor || "#f6b33d";
      coneNode = (
        <g>
          <path
            d={`M ${hx} ${hy} L ${x1} ${y1} A ${coneLen} ${coneLen} 0 ${largeArc} 1 ${x2} ${y2} Z`}
            fill={`${coneStroke}26`}
            stroke={`${coneStroke}aa`}
            strokeWidth="2"
          />
          <line x1={hx} y1={hy} x2={mx} y2={my} stroke="#dfff00" strokeWidth="3" markerEnd="url(#predArrow)" />
          <g transform={`translate(${mx}, ${my})`}>
            <rect x="-36" y="-26" width="72" height="17" rx="4" fill="#101418ee" stroke="#dfff0088" strokeWidth="1" />
            <text x="0" y="-14" textAnchor="middle" fill="#dfff00" fontSize="10" fontWeight="700">
              {headingIndicator.headingDeg}° ±{tol}°
            </text>
            {onDragHeading && (
              <circle
                cx="0"
                cy="0"
                r="10"
                fill="#dfff0044"
                stroke="#dfff00"
                strokeWidth="2.4"
                style={{ cursor: draggingKind === "heading" ? "grabbing" : "grab" }}
                onPointerDown={(e) => beginDrag(e, { kind: "heading" })}
              >
                <title>拖拽箭头可直接旋转预设移动/准星方向</title>
              </circle>
            )}
          </g>
        </g>
      );
    } else if (headingIndicator.mode === "stationary_hold") {
      coneNode = (
        <g>
          <circle cx={hx} cy={hy} r="28" fill="none" stroke="#5eb2ff" strokeWidth="2.5" strokeDasharray="3 3" />
          <text x={hx} y={hy + 4} textAnchor="middle" fill="#5eb2ff" fontSize="11" fontWeight="700">
            HOLD
          </text>
        </g>
      );
    }
  }

  // Camera paths (either multi-camera pool overlay or single trajectory)
  const effectiveCamPaths: CameraPathOverlay[] =
    cameraPaths.length > 0
      ? cameraPaths
      : (activeTrajectoryWaypoints.length >= 2 ? activeTrajectoryWaypoints : waypoints).length > 0
        ? [
            {
              id: "active",
              name: "Camera",
              weight: 100,
              selected: true,
              waypoints: activeTrajectoryWaypoints.length >= 2 ? activeTrajectoryWaypoints : waypoints,
            },
          ]
        : [];
  const sortedCamPaths = [...effectiveCamPaths].sort((a, b) => Number(Boolean(a.selected)) - Number(Boolean(b.selected)));

  // Live 3D Cinematic Camera Frustum Cone
  let camCone = null;
  if (activeCameraPose) {
    const [cx, cy] = projectToRadar(activeCameraPose.x, activeCameraPose.y, activeCameraPose.z, mapMeta);
    const yawRad = (-activeCameraPose.rY * Math.PI) / 180;
    const halfFov = ((activeCameraPose.fov || 90) * 0.42 * Math.PI) / 180;
    const coneLen = 115;
    const x1 = cx + Math.cos(yawRad - halfFov) * coneLen;
    const y1 = cy + Math.sin(yawRad - halfFov) * coneLen;
    const x2 = cx + Math.cos(yawRad + halfFov) * coneLen;
    const y2 = cy + Math.sin(yawRad + halfFov) * coneLen;
    camCone = (
      <g>
        <polygon points={`${cx},${cy} ${x1},${y1} ${x2},${y2}`} fill="#59f2ff30" stroke="#59f2ff88" strokeWidth="1.5" />
        <circle cx={cx} cy={cy} r="13" fill="#101214" stroke="#59f2ff" strokeWidth="3.5" />
        <text x={cx} y={cy - 18} textAnchor="middle" fill="#59f2ff" fontSize="14" fontWeight="700">
          3D CAM (FOV {activeCameraPose.fov})
        </text>
      </g>
    );
  }

  // Interactive center + perimeter resize handle coordinates
  const iCenterPx =
    interactiveCenter && mapMeta
      ? projectToRadar(interactiveCenter[0], interactiveCenter[1], interactiveCenter[2] ?? 20, mapMeta)
      : null;
  const iRadiusPx = worldDistToSvg(interactiveRadius, mapMeta);

  return (
    <div className="radar-square-box">
      <img
        className="radar-bg"
        src={`/assets/logos/radars/${mapName}/radar.png`}
        alt={mapName}
        onError={(e) => {
          const fallback = "/assets/logos/radars/de_dust2/radar.png";
          if (e.currentTarget.getAttribute("src") !== fallback) e.currentTarget.src = fallback;
        }}
      />
      <svg
        ref={svgRef}
        className="radar-overlay"
        viewBox="0 0 1000 1000"
        onClick={handleClick}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        style={{
          cursor: draggingKind ? "grabbing" : onMapClick ? "crosshair" : "default",
          touchAction: "none",
        }}
      >
        <defs>
          <marker id="predArrow" markerWidth="6" markerHeight="6" refX="4" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill="#dfff00" />
          </marker>
          <marker id="moveArrow" markerWidth="6" markerHeight="6" refX="4" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill={corridorColor} />
          </marker>
          <marker id="chainLinkArrow" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">
            <path d="M0,0 L7,3.5 L0,7 Z" fill="#f472ff" />
          </marker>
        </defs>

        {/* Per-map trigger zones color-coded by team (or emerald for empty-zone detectors) */}
        {mapCinematics.map((c) => {
          const [cx, cy] = projectToRadar(
            c.trigger.center[0],
            c.trigger.center[1],
            c.trigger.center[2],
            mapMeta
          );
          const rPx = worldDistToSvg(c.trigger.radius, mapMeta);
          const isEmptyZone = c.trigger.type === "zone_empty";
          const colors = isEmptyZone
            ? { stroke: "#38f29c", fill: "#38f29c16" }
            : teamStroke(c.trigger.team);
          const isSel = !selectedZoneId || c.id === selectedZoneId;
          const shortName = c.name.split("·")[1]?.trim() || c.name;
          const teamTag = c.trigger.team === "ANY" ? "全场" : c.trigger.team;
          return (
            <g key={c.id} opacity={isSel ? 1 : 0.42}>
              <circle
                cx={cx}
                cy={cy}
                r={rPx}
                fill={colors.fill}
                stroke={colors.stroke}
                strokeWidth={isSel ? "2.6" : "1.6"}
                strokeDasharray={isEmptyZone ? (isSel ? "10 4" : "6 5") : isSel ? "7 4" : "4 6"}
              />
              <text
                x={cx}
                y={cy - rPx - 6}
                textAnchor="middle"
                fill={colors.stroke}
                fontSize="14"
                fontWeight="700"
              >
                {shortName} [{isEmptyZone ? `${teamTag}无人·×2.5` : c.trigger.team}]
                {!c.enabled ? " (仅连播)" : ""}
              </text>
            </g>
          );
        })}

        {/* Active Chain Link Arc (Source Zone -> Target Zone) */}
        {chainLink && mapMeta && (() => {
          const [fx, fy] = projectToRadar(chainLink.from[0], chainLink.from[1], chainLink.from[2], mapMeta);
          const [tx, ty] = projectToRadar(chainLink.to[0], chainLink.to[1], chainLink.to[2], mapMeta);
          const mx = (fx + tx) / 2;
          const my = (fy + ty) / 2;
          const dx = tx - fx;
          const dy = ty - fy;
          const len = Math.max(1, Math.hypot(dx, dy));
          const cxCtrl = mx - (dy / len) * Math.min(75, len * 0.2);
          const cyCtrl = my + (dx / len) * Math.min(75, len * 0.2);
          return (
            <g>
              <path
                d={`M ${fx} ${fy} Q ${cxCtrl} ${cyCtrl} ${tx} ${ty}`}
                fill="none"
                stroke="#f472ff"
                strokeWidth="2.6"
                strokeDasharray="6 5"
                markerEnd="url(#chainLinkArrow)"
                opacity="0.88"
              />
              {chainLink.label && (
                <text
                  x={cxCtrl}
                  y={cyCtrl - 6}
                  textAnchor="middle"
                  fill="#f8a5ff"
                  fontSize="11"
                  fontWeight="700"
                >
                  {chainLink.label}
                </text>
              )}
            </g>
          );
        })()}

        {/* Active Chain Rule custom circular detection zone preview */}
        {chainPreviewZone && mapMeta && (() => {
          const [px, py] = projectToRadar(
            chainPreviewZone.center[0],
            chainPreviewZone.center[1],
            chainPreviewZone.center[2] ?? 20,
            mapMeta
          );
          const prPx = worldDistToSvg(chainPreviewZone.radius, mapMeta);
          return (
            <g>
              <circle
                cx={px}
                cy={py}
                r={prPx}
                fill="#f472ff18"
                stroke="#f472ff"
                strokeWidth="2.8"
                strokeDasharray="8 4"
              />
              <text x={px} y={py - prPx - 6} textAnchor="middle" fill="#f8a5ff" fontSize="13" fontWeight="700">
                {chainPreviewZone.label} ({chainPreviewZone.radius}u)
              </text>
            </g>
          );
        })()}

        {/* Interactive Drag Handles for Active Zone/Rule Center & Radius */}
        {iCenterPx && (onDragCenter || onDragRadius) && (
          <g>
            {onDragCenter && (
              <circle
                cx={iCenterPx[0]}
                cy={iCenterPx[1]}
                r="10"
                fill="#101418ee"
                stroke="#dfff00"
                strokeWidth="2.5"
                style={{ cursor: draggingKind === "center" ? "grabbing" : "grab" }}
                onPointerDown={(e) => beginDrag(e, { kind: "center" })}
              >
                <title>拖拽调整点位/规则中心位置</title>
              </circle>
            )}
            {onDragRadius && (
              <g transform={`translate(${iCenterPx[0] + iRadiusPx}, ${iCenterPx[1]})`}>
                <circle
                  cx="0"
                  cy="0"
                  r="8"
                  fill="#101418ee"
                  stroke="#59f2ff"
                  strokeWidth="2.4"
                  style={{ cursor: draggingKind === "radius" ? "grabbing" : "ew-resize" }}
                  onPointerDown={(e) => beginDrag(e, { kind: "radius" })}
                >
                  <title>拖拽缩放检测半径 ({interactiveRadius}u)</title>
                </circle>
              </g>
            )}
          </g>
        )}

        {/* Heading cone or stationary hold marker */}
        {coneNode}

        {/* True-Scale Calibrated Player Movement Corridor Polyline */}
        {movePts.length >= 2 && (
          <g>
            <polyline
              points={moveStr}
              fill="none"
              stroke={`${corridorColor}28`}
              strokeWidth={corridorStrokePx}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points={moveStr}
              fill="none"
              stroke={`${corridorColor}66`}
              strokeWidth={Math.max(4, corridorStrokePx)}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="10 8"
            />
            <polyline
              points={moveStr}
              fill="none"
              stroke={corridorColor}
              strokeWidth="3.4"
              strokeDasharray="8 4"
              markerEnd="url(#moveArrow)"
            />
            {/* Per-segment direction & world length/angle readout */}
            {movePts.slice(0, -1).map(([ax, ay], idx) => {
              const [bx, by] = movePts[idx + 1];
              const wa = movementPath[idx];
              const wb = movementPath[idx + 1];
              const segDist = Math.round(Math.hypot(wb[0] - wa[0], wb[1] - wa[1]));
              const segYaw = Math.round((Math.atan2(wb[1] - wa[1], wb[0] - wa[0]) * 180) / Math.PI);
              const midX = (ax + bx) / 2;
              const midY = (ay + by) / 2;
              const tolSuffix = corridorToleranceDeg !== undefined ? `±${corridorToleranceDeg}°` : "";
              return (
                <g key={`seg-${idx}`} transform={`translate(${midX}, ${midY})`}>
                  <rect x="-46" y="-22" width="92" height="16" rx="4" fill="#101418dd" stroke={`${corridorColor}99`} strokeWidth="1" />
                  <text x="0" y="-11" textAnchor="middle" fill={corridorColor} fontSize="10" fontWeight="700">
                    {segYaw}°{tolSuffix} · {segDist}u
                  </text>
                </g>
              );
            })}
          </g>
        )}
        {movePts.map(([px, py], idx) => (
          <g
            key={`m-${idx}`}
            style={{ cursor: onDragTrajectoryPoint ? (draggingKind === "traj" ? "grabbing" : "grab") : "default" }}
            onPointerDown={
              onDragTrajectoryPoint ? (e) => beginDrag(e, { kind: "traj", index: idx }) : undefined
            }
            onContextMenu={
              onRemoveTrajectoryPoint
                ? (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveTrajectoryPoint(idx);
                  }
                : undefined
            }
          >
            <circle cx={px} cy={py} r="10.5" fill="#18140dee" stroke={corridorColor} strokeWidth="2.6">
              <title>节点 M{idx + 1}：拖拽移动位置 / 右键删除</title>
            </circle>
            <text x={px} y={py + 3.5} textAnchor="middle" fill={corridorColor} fontSize="9.5" fontWeight="700">
              M{idx + 1}
            </text>
          </g>
        ))}

        {/* Multi-camera paths (unselected muted, selected bright cyan) */}
        {sortedCamPaths.map((cp) => {
          const pts = cp.waypoints.map((w) => projectToRadar(w.x, w.y, w.z, mapMeta));
          const pStr = pts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
          const active = cp.selected !== false;
          return (
            <g key={cp.id} opacity={active ? 1 : 0.42}>
              {pts.length >= 2 && (
                <polyline
                  points={pStr}
                  fill="none"
                  stroke="#59f2ff"
                  strokeWidth={active ? "3.8" : "2.2"}
                  strokeDasharray={active ? "7 4" : "4 5"}
                />
              )}
              {pts.map(([px, py], idx) => (
                <g key={`${cp.id}-${idx}`}>
                  <circle
                    cx={px}
                    cy={py}
                    r={active ? 9 : 6}
                    fill="#101214"
                    stroke="#59f2ff"
                    strokeWidth={active ? "2.8" : "1.8"}
                  />
                  {active && (
                    <text x={px} y={py + 4} textAnchor="middle" fill="#59f2ff" fontSize="11" fontWeight="700">
                      {idx + 1}
                    </text>
                  )}
                </g>
              ))}
            </g>
          );
        })}

        {/* Live 3D Cinematic Camera Frustum */}
        {camCone}

        {/* Players, vision cones, predicted vectors & condition match badges */}
        {players.map((p) => {
          if (!p.alive) return null;
          const [px, py] = projectToRadar(p.x, p.y, p.z, mapMeta);
          const traj = trajMap.get(p.steamid);
          const pred = predMap.get(p.steamid);
          const matchDiag = playerMatchMap[p.steamid];
          const isObserved = p.steamid === observedSteamId && !activeCameraPose;
          const color = p.team === "CT" ? "#5eb2ff" : "#f6b33d";
          const killPct = Math.round((pred?.killProb || 0) * 100);
          const rad = (-p.yaw * Math.PI) / 180;
          const vx = Math.cos(rad) * 28;
          const vy = Math.sin(rad) * 28;

          let predLine = null;
          if (traj && traj.speed > 25) {
            const [tx, ty] = projectToRadar(traj.predX, traj.predY, traj.predZ, mapMeta);
            predLine = (
              <g>
                <line
                  x1={px}
                  y1={py}
                  x2={tx}
                  y2={ty}
                  stroke="#dfff00"
                  strokeWidth="2.5"
                  strokeDasharray="4 3"
                  markerEnd="url(#predArrow)"
                />
                <text x={tx + 6} y={ty - 4} fill="#dfff00" fontSize="10" fontWeight="700">
                  {traj.speed}u/s
                </text>
              </g>
            );
          }

          return (
            <g key={p.steamid}>
              {predLine}
              <line x1={px} y1={py} x2={px + vx} y2={py + vy} stroke={color} strokeWidth="3" opacity="0.8" />
              {matchDiag?.matched && (
                <circle cx={px} cy={py} r="17" fill="#3cff8822" stroke="#4eff95" strokeWidth="2.6" />
              )}
              {matchDiag && !matchDiag.matched && matchDiag.shortTag?.startsWith("✗") && (
                <circle
                  cx={px}
                  cy={py}
                  r="17"
                  fill="#ff556622"
                  stroke="#ff6b7a"
                  strokeWidth="2.4"
                  strokeDasharray="4 3"
                />
              )}
              {isObserved && (
                <circle
                  cx={px}
                  cy={py}
                  r="22"
                  fill="none"
                  stroke="#dfff00"
                  strokeWidth="3"
                />
              )}
              <circle cx={px} cy={py} r="11" fill={color} stroke="#101214" strokeWidth="2.5" />
              <text
                x={px}
                y={py - 16}
                textAnchor="middle"
                fill={matchDiag?.matched ? "#6fff9f" : isObserved ? "#dfff00" : "#eef3ea"}
                fontSize="14"
                fontWeight="700"
              >
                {matchDiag?.matched ? "✓ " : ""}
                {p.name} {killPct > 15 ? `(${killPct}%)` : ""}
              </text>
              {matchDiag && matchDiag.shortTag && (
                <text
                  x={px}
                  y={py + 25}
                  textAnchor="middle"
                  fill={matchDiag.matched ? "#6fff9f" : "#ffbe73"}
                  fontSize="10.5"
                  fontWeight="700"
                >
                  {matchDiag.shortTag}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
