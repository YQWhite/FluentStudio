// Official VDO.Ninja iframe API: main.js getStats -> lib.js getQuickStats().
// `view-connection:true` and `video-element-created` do not prove decoded video.
export function vdoCameraApi(source) {
  try {
    const url = new URL(source);
    if (
      !["vdo.ninja", "www.vdo.ninja"].includes(url.hostname) ||
      !["http:", "https:"].includes(url.protocol)
    )
      return null;
    return { origin: url.origin, streamId: url.searchParams.get("view") || "" };
  } catch {
    return null;
  }
}

export function trustedCameraMessage(event, frameWindow, origin) {
  return (
    !!frameWindow &&
    event.source === frameWindow &&
    event.origin === origin &&
    !!event.data &&
    typeof event.data === "object" &&
    !Array.isArray(event.data)
  );
}

export function vdoVideoEvidence(data, streamId = "") {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (
    data.action === "view-connection" &&
    data.value === false &&
    (!streamId || !data.streamID || data.streamID === streamId)
  )
    return "disconnected";
  if (
    !data.stats ||
    typeof data.stats !== "object" ||
    !data.stats.inbound ||
    typeof data.stats.inbound !== "object"
  )
    return null;
  const streams = streamId
    ? [data.stats.inbound[streamId]].filter(Boolean)
    : Object.values(data.stats.inbound);
  for (const stream of streams) {
    if (!stream || typeof stream !== "object") continue;
    for (const track of Object.values(stream)) {
      if (!track || typeof track !== "object") continue;
      const video = track.type === "Video Stream" || track._type === "video";
      const fps = Number(track.FPS);
      if (video && Number.isFinite(fps) && fps > 0) return "video";
    }
  }
  return "missing";
}
