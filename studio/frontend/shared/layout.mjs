// Measured from the user's 3840x2160 Beijing 2026 reference; values are 1920x1080 pixels.
// Different source artwork may change its internal silhouette, never the enclosing rectangles.
export const layout = {
  scoreboard: { x: 760, y: 28, w: 400, h: 104 },
  series: { x: 16, y: 28, w: 452, h: 24 },
  radar: { x: 16, y: 62, w: 452, h: 452 },
  rosterLeft: { x: 16, y: 612, w: 310, h: 452 },
  rosterRight: { x: 1594, y: 612, w: 310, h: 452 },
  playerRow: { y: 656, h: 72, pitch: 84, aliveWidth: 310, deadWidth: 216 },
  focus: { x: 812, y: 860, w: 296, h: 204 },
  timeoutBadge: { x: 1640, y: 490, w: 230, h: 74 },
  coachLeft: { x: 45, y: 665, w: 235, h: 90 },
  coachRight: { x: 1640, y: 665, w: 230, h: 90 },
  economySummary: { x: 45, y: 766, w: 1825, h: 66 },
  equipmentLeft: { x: 10, y: 838, w: 646, h: 192 },
  timeoutBrand: { x: 656, y: 838, w: 603, h: 192 },
  equipmentRight: { x: 1259, y: 838, w: 646, h: 192 },
  sponsor: { x: 1554, y: 40, w: 260, h: 90 },
  watermark: { x: 1827, y: 47, w: 76, h: 76 },
};
export function layoutVariables() {
  return Object.fromEntries(
    Object.entries(layout).flatMap(([name, rect]) =>
      Object.entries(rect).map(([axis, value]) => [
        `--${name}-${axis}`,
        `${value}px`,
      ]),
    ),
  );
}
