import { memo, useEffect, useMemo, useState } from "react";
import { Presence } from "../hud/motion";
import { useSettings } from "../state/store";
import type { Settings } from "../types";
import "../styles/sponsor-banner.css";
import { fitLogo } from "../hud/logo-fit";

type Sponsor = Settings["sponsors"]["items"][number];
type PreparedSponsor = Sponsor & { fit: ReturnType<typeof fitLogo> };
type Carousel = {
  layers: [PreparedSponsor | null, PreparedSponsor | null];
  active: 0 | 1;
};
const emptyCarousel = (): Carousel => ({ layers: [null, null], active: 0 });
const assetKey = (item: Sponsor) => `${item.id}:${item.image}`;

export const SponsorBanner = memo(function SponsorBanner({
  visible,
}: {
  visible?: boolean;
}) {
  const settings = useSettings();
  const config = settings.sponsors;
  const legacyImage = settings.broadcast.sponsorLogo;
  const candidates = useMemo(
    () =>
      config.items.length
        ? config.items.filter((item) => !!item.image)
        : legacyImage
          ? [{ id: "legacy-sponsor", name: "合作伙伴", image: legacyImage }]
          : [],
    [config.items, legacyImage],
  );
  const [ready, setReady] = useState<PreparedSponsor[]>([]);
  const [carousel, setCarousel] = useState<Carousel>(emptyCarousel);
  const [pageVisible, setPageVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState === "visible",
  );
  const enabled = visible ?? config.enabled;
  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  // 先加载并测量素材，跳过超时或损坏的图片，轮播只使用已就绪的素材。
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const cleanups: (() => void)[] = [];
    const loads = candidates.map(
      (item) =>
        new Promise<PreparedSponsor | null>((resolve) => {
          const picture = new Image();
          const finish = (loaded: boolean) => {
            clearTimeout(timer);
            picture.onload = picture.onerror = null;
            resolve(
              loaded ? { ...item, fit: fitLogo(picture, 233, 64) } : null,
            );
          };
          const timer = setTimeout(() => finish(false), 4000);
          picture.onload = () => finish(picture.naturalWidth > 0);
          picture.onerror = () => finish(false);
          picture.src = item.image;
          cleanups.push(() => {
            clearTimeout(timer);
            picture.onload = picture.onerror = null;
          });
        }),
    );
    void Promise.all(loads).then((items) => {
      if (active)
        setReady(items.filter((item): item is PreparedSponsor => !!item));
    });
    return () => {
      active = false;
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [candidates, enabled]);
  const available = useMemo(() => {
    const loaded = new Map(ready.map((item) => [assetKey(item), item]));
    return candidates
      .map((item) => loaded.get(assetKey(item)))
      .filter((item): item is PreparedSponsor => !!item);
  }, [ready, candidates]);
  useEffect(() => {
    setCarousel((before) => {
      const current = before.layers[before.active];
      if (
        current &&
        available.some((item) => assetKey(item) === assetKey(current))
      )
        return before;
      return { layers: [available[0] || null, null], active: 0 };
    });
  }, [available]);
  // 轮播保留上一张所在的图层，让新旧素材可以交叉淡入淡出。页面隐藏时暂停换图。
  useEffect(() => {
    if (!enabled || !pageVisible || available.length < 2) return;
    const timer = setInterval(
      () => {
        setCarousel((before) => {
          const current = before.layers[before.active];
          const index = available.findIndex(
            (item) => current && assetKey(item) === assetKey(current),
          );
          const next = available[(index + 1) % available.length];
          const active = before.active === 0 ? 1 : 0;
          const layers: Carousel["layers"] = [...before.layers];
          layers[active] = next;
          return { layers, active };
        });
      },
      Math.min(120, Math.max(3, config.interval || 10)) * 1000,
    );
    return () => clearInterval(timer);
  }, [available, config.interval, enabled, pageVisible]);
  return (
    <Presence
      visible={enabled && available.length > 0}
      className="sponsor-banner"
      duration={300}
    >
      <div className="sponsor-carousel" aria-label="赛事合作伙伴">
        {carousel.layers.map((item, layer) =>
          item ? (
            <div
              key={`${layer}:${assetKey(item)}`}
              className={`sponsor-slide ${layer === carousel.active ? "active" : ""}`}
              data-sponsor-id={item.id}
              style={{ width: item.fit.width, height: item.fit.height }}
              aria-hidden={layer !== carousel.active}
            >
              <img
                src={item.image}
                alt={item.name || "合作伙伴"}
                style={item.fit.image}
                onError={() =>
                  setReady((items) =>
                    items.filter((ready) => ready.image !== item.image),
                  )
                }
              />
            </div>
          ) : null,
        )}
      </div>
    </Presence>
  );
});
