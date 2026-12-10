// Inspect the final window screenshot. Capturing a canvas element alone can hide compositing bugs.
export async function inspectRadarInWindow(page, frame, screenshot) {
  const iframe =
    frame === page
      ? { x: 0, y: 0 }
      : await page.locator('iframe[src="/preview"]').boundingBox();
  const radar = await frame.locator(".radar-canvas").evaluate((node) => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const root = await page.evaluate(() => ({
    width: innerWidth,
    scrollX,
    scrollY,
  }));
  return page.evaluate(
    async ({ data, iframe, radar, root }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const scale = image.width / root.width;
      const x = Math.round((iframe.x + radar.x + root.scrollX) * scale);
      const y = Math.round((iframe.y + radar.y + root.scrollY) * scale);
      const width = Math.round(radar.width * scale);
      const height = Math.round(radar.height * scale);
      const pixels = context.getImageData(x, y, width, height).data;
      let mapPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        // Dark blue radar floors; excludes pale blue sky in the preview photograph.
        const r = pixels[i],
          g = pixels[i + 1],
          b = pixels[i + 2];
        if (
          r < 110 &&
          b < 175 &&
          b > r + 10 &&
          b > g + 5 &&
          pixels[i + 3] > 100
        )
          mapPixels++;
      }
      return {
        ratio: mapPixels / (width * height),
        x,
        y,
        width,
        height,
        screenshotWidth: image.width,
        screenshotHeight: image.height,
      };
    },
    { data: screenshot.toString("base64"), iframe, radar, root },
  );
}
