import {
  desktopPreflight,
  type PreflightAsset,
  type PreflightItem,
} from "../../shared/preflight.mjs";

function bounded<T>(
  promise: Promise<T>,
  milliseconds: number,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error, value?: T) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(value as T);
    };
    const abort = () => finish(new Error("aborted"));
    const timer = window.setTimeout(
      () => finish(new Error("timeout")),
      milliseconds,
    );
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => finish(undefined, value),
      (error) => finish(error),
    );
  });
}

export async function probeDesktop(
  scope: { obs: boolean; replay: boolean },
  signal: AbortSignal,
) {
  if (!window.desktop) return desktopPreflight({ available: false, scope });
  const [scan, replay] = await Promise.allSettled([
    bounded(window.desktop.invoke("gsi-scan"), 5000, signal),
    bounded(
      window.desktop.invoke("replay", { action: "status" }),
      3500,
      signal,
    ),
  ]);
  return desktopPreflight({
    available: true,
    scope,
    scan: scan.status === "fulfilled" ? scan.value : undefined,
    replay: replay.status === "fulfilled" ? replay.value : undefined,
    errors: { replay: replay.status === "rejected" },
  });
}

export interface AssetProblem {
  path: string;
  target: PreflightAsset["target"];
}
export async function probeAssets(
  assets: PreflightAsset[],
  parent: AbortSignal,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent.addEventListener("abort", abort, { once: true });
  if (parent.aborted) controller.abort();
  const deadline = window.setTimeout(abort, 10000);
  const signal = controller.signal,
    limit = 256,
    selected = assets.slice(0, limit),
    problems: AssetProblem[] = [];
  let index = 0;
  async function inspect(asset: PreflightAsset): Promise<boolean> {
    if (signal.aborted) return false;
    if (asset.kind === "image")
      return new Promise((resolve) => {
        const image = new Image();
        const done = (ok: boolean) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
          image.onload = image.onerror = null;
          image.removeAttribute("src");
          resolve(ok);
        };
        const cancel = () => done(false);
        const timer = window.setTimeout(cancel, 2500);
        signal.addEventListener("abort", cancel, { once: true });
        image.onload = () =>
          done(image.naturalWidth > 0 && image.naturalHeight > 0);
        image.onerror = cancel;
        image.src = asset.path;
      });
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = window.setTimeout(cancel, 2500);
    try {
      const response = await fetch(asset.path, {
        method: asset.kind === "font" ? "GET" : "HEAD",
        cache: "no-store",
        signal: request.signal,
      });
      if (!response.ok) return false;
      if (asset.kind === "font") {
        const font = new FontFace(
          "fluent-preflight",
          await response.arrayBuffer(),
        );
        await bounded(font.load(), 2500, signal);
        return font.status === "loaded";
      }
      // Audio can be arbitrarily large. Check accessibility without playing or downloading it.
      return (
        response.ok &&
        /^(audio\/|application\/octet-stream)/i.test(
          response.headers.get("content-type") || "",
        )
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }
  try {
    await Promise.all(
      Array.from({ length: Math.min(6, selected.length) }, async () => {
        while (index < selected.length) {
          const asset = selected[index++];
          if (!(await inspect(asset)))
            problems.push({ path: asset.path, target: asset.target });
        }
      }),
    );
  } finally {
    clearTimeout(deadline);
    parent.removeEventListener("abort", abort);
  }
  const truncated = assets.length > limit;
  const item: PreflightItem = {
    id: "assets",
    title: "图片、字体与音频素材",
    status: problems.length || truncated ? "warn" : "pass",
    detail: problems.length
      ? "部分素材无法加载或检查超时，请查看素材明细。"
      : truncated
        ? "素材数量较多，本次仅检查前 256 项，请分批核对其余素材。"
        : "本场配置引用的图片与字体可加载，音频文件可访问；未播放任何音频。",
    target: problems[0]?.target || "canvas",
  };
  return { item, problems };
}
