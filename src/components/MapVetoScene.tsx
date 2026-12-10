import type { CSSProperties } from "react";
import maps from "../../shared/maps.json";
import {
  mapScoreView,
  normalizeMapName,
  resolveVetoRows,
  vetoAction,
} from "../../shared/map-series.mjs";
import { useMatch, useSettings } from "../state/store";
import type { Match, Settings } from "../types";
import { MapVetoBackdrop } from "./MapVetoBackdrop";

const brand = "/assets/marks/fluent-tight.svg";
const photographs: Record<string, number> = {
  ancient: 1,
  cache: 1,
  anubis: 2,
  dust2: 1,
  inferno: 3,
  mirage: 1,
  nuke: 2,
  train: 1,
};
const number = (value: number) => String(value).padStart(2, "0");
const teamColor = (color: string) => ({ "--bp-team": color }) as CSSProperties;

// 将常见地图别名归一到资源名，按预置照片、雷达图、通用背景的顺序取封面。
function mapCover(map: string) {
  const key = normalizeMapName(map)
    .replace(/[\s_-]+/g, "")
    .replace(/^dustii$/, "dust2");
  const photo = Object.hasOwn(photographs, key) && photographs[key];
  if (photo) return { src: `/assets/maps/${key}-${photo}.jpg`, style: "photo" };
  if (Object.hasOwn(maps, `de_${key}`))
    return { src: `/assets/logos/radars/de_${key}/radar.png`, style: "radar" };
  return { src: "/assets/marks/bp-liquid.svg", style: "abstract" };
}

export function MapVetoScene() {
  const settings = useSettings(),
    match = useMatch();
  return <MapVetoGraphic settings={settings} match={match} />;
}

export function MapVetoGraphic({
  settings,
  match,
}: {
  settings: Settings;
  match: Match;
}) {
  const { teams, event, stage, matchRules } = settings;
  const rows: Settings["veto"] = resolveVetoRows(settings, match);
  return (
    <section className="bp-scene" aria-label="地图 BP 展示">
      <MapVetoBackdrop />
      <header className="bp-masthead">
        <span className="bp-event">{event || "FLUENT STUDIO"}</span>
        <span className="bp-stage-label">{stage || "MATCH DAY"}</span>
      </header>
      <div className="bp-matchup">
        {(["A", "B"] as const).map((slot) => {
          const team = teams[slot];
          return (
            <div
              className={`bp-team bp-team-${slot.toLowerCase()}`}
              key={slot}
              style={teamColor(team.color)}
            >
              <img className="bp-team-logo" src={team.logo || brand} alt="" />
              <div className="bp-team-copy">
                <strong className="bp-team-name">
                  {team.name || team.short}
                </strong>
                <small className="bp-team-short">
                  {team.short || `TEAM ${slot}`}
                </small>
              </div>
            </div>
          );
        })}
        <div className="bp-heading">
          <h1>MAP VETO</h1>
          <b className="bp-bestof">BEST OF {matchRules.bestOf}</b>
        </div>
      </div>
      <div className="bp-cards" data-count={rows.length}>
        {rows.map((row, i) => {
          const action = vetoAction(row, teams),
            cover = mapCover(row.map);
          const { picker, score } = mapScoreView(row, teams);
          const team =
            picker === "A" || picker === "B"
              ? teams[picker as "A" | "B"]
              : null;
          const name = normalizeMapName(row.map);
          const displayName = /^dust(?:[\s_-]?(?:2|ii))$/i.test(name)
            ? "DUST II"
            : row.map
                .trim()
                .split(/[\\/]/)
                .pop()
                ?.replace(/^(de|cs)_/i, "") || "—";
          const caption =
            action === "decider"
              ? "REMAINING MAP"
              : team?.short || team?.name || row.picker || "—";
          const status =
            row.state === "complete"
              ? "FINAL"
              : row.state === "live"
                ? "LIVE"
                : "UP NEXT";
          return (
            <article
              key={i}
              className="bp-card"
              data-slot={i + 1}
              data-map={name}
              data-action={action}
              data-cover={cover.style}
            >
              <div className="bp-card-face">
                <img className="bp-cover" src={cover.src} alt="" />
                <div className="bp-card-shade" aria-hidden="true" />
                <span className="bp-index">{number(i + 1)}</span>
                <div
                  className="bp-card-operation"
                  style={team ? teamColor(team.color) : undefined}
                >
                  <img
                    className="bp-card-mark"
                    src={team?.logo || brand}
                    alt=""
                  />
                  <b className="bp-action">{action}</b>
                </div>
                <strong className="bp-map-name">{displayName}</strong>
              </div>
              <div className="bp-card-meta">
                <span className="bp-picker">{caption}</span>
                {action !== "ban" && (
                  <small className="bp-score" data-state={row.state}>
                    {score || status}
                  </small>
                )}
              </div>
            </article>
          );
        })}
        {!rows.length && <div className="bp-empty">VETO PENDING</div>}
      </div>
      <footer className="bp-footer">
        <span>VETO ORDER</span>
        <span>{number(rows.length)} MAPS</span>
      </footer>
    </section>
  );
}
