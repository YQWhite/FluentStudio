// Measure transparent padding once on load; fit the visible artwork, not the
// uploaded canvas. Opaque artwork keeps its complete rectangle and aspect ratio.
const boundsCache = new Map<
  string,
  { x: number; y: number; w: number; h: number }
>();
export function fitLogo(
  image: HTMLImageElement,
  maxWidth: number,
  maxHeight: number,
) {
  let bounds = boundsCache.get(image.src);
  if (!bounds) {
    const ratio = Math.min(
      1,
      512 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let left = canvas.width,
      right = -1,
      top = canvas.height,
      bottom = -1;
    try {
      const pixels = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      ).data;
      for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++) {
          if (pixels[(y * canvas.width + x) * 4 + 3] <= 12) continue;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
    } catch {
      /* Preserve complete artwork when pixels cannot be read. */
    }
    bounds =
      right < left
        ? { x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight }
        : {
            x: (left / canvas.width) * image.naturalWidth,
            y: (top / canvas.height) * image.naturalHeight,
            w: ((right - left + 1) / canvas.width) * image.naturalWidth,
            h: ((bottom - top + 1) / canvas.height) * image.naturalHeight,
          };
    boundsCache.set(image.src, bounds);
    if (boundsCache.size > 128)
      boundsCache.delete(boundsCache.keys().next().value!);
  }
  const scale = Math.min(maxWidth / bounds.w, maxHeight / bounds.h);
  return {
    width: bounds.w * scale,
    height: bounds.h * scale,
    image: {
      width: image.naturalWidth * scale,
      height: image.naturalHeight * scale,
      left: -bounds.x * scale,
      top: -bounds.y * scale,
    },
  };
}
