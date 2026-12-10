// Imported radar metadata uses a 1024px reference and a bottom-left origin.
// Split offsets are percentages measured from the bottom-left as well.
export function project(pos, meta) {
  if (!pos || !meta) return null;
  const split = meta.splits?.find(
    (s) => pos[2] < s.bounds.top && pos[2] >= s.bounds.bottom,
  );
  return [
    (pos[0] + meta.offset.x) / meta.resolution / 1024 +
      (split?.offset.x || 0) / 100,
    1 -
      (pos[1] + meta.offset.y) / meta.resolution / 1024 -
      (split?.offset.y || 0) / 100,
  ];
}
export function unproject(point, meta, z = 0) {
  return [
    point[0] * 1024 * meta.resolution - meta.offset.x,
    (1 - point[1]) * 1024 * meta.resolution - meta.offset.y,
    z,
  ];
}
