export function cameraUrl(value) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > 4096)
    throw new Error("摄像头链接必须是有效的 HTTP / HTTPS 播放器网页地址");
  const text = value.trim();
  if (!text) return "";
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("请输入完整的摄像头播放器网页链接（http:// 或 https://）");
  }
  if (!["http:", "https:"].includes(parsed.protocol))
    throw new Error("请填写 HTTP / HTTPS 播放器网页链接");
  return text;
}

export function cameraEmbedUrl(value) {
  const source = cameraUrl(value);
  if (!source) return "";
  const parsed = new URL(source);
  if (
    parsed.hostname === "vdo.ninja" ||
    parsed.hostname.endsWith(".vdo.ninja")
  ) {
    if (!parsed.searchParams.has("cleanoutput"))
      parsed.searchParams.set("cleanoutput", "1");
    if (!parsed.searchParams.has("noaudio"))
      parsed.searchParams.set("noaudio", "1");
    if (!parsed.searchParams.has("cover"))
      parsed.searchParams.set("cover", "1");
    if (
      !["scale", "viewwidth", "vw", "viewheight", "vh"].some((key) =>
        parsed.searchParams.has(key),
      )
    )
      parsed.searchParams.set("scale", "100");
    if (
      !["videobitrate", "bitrate", "vb"].some((key) =>
        parsed.searchParams.has(key),
      )
    )
      parsed.searchParams.set("videobitrate", "4000");
  }
  return parsed.href;
}
