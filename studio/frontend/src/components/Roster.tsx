import { Crosshair } from "lucide-react";
import { memo, useRef } from "react";
import { GrenadeSlots, grenadeSlots } from "../../shared/grenade-slots.mjs";
import { identity, sideColor } from "../hud/identity";
import { DamageTrail } from "../hud/motion";
import { useMatch, useSettings } from "../state/store";
import type { Player, Team, Weapon } from "../types";
import {
  PlayerAction,
  PlayerFire,
  PlayerFlash,
  PlayerSmoke,
} from "./PlayerSmoke";
import "../styles/players.css";
import { DeathIcon } from "./DeathIcon";
export function WeaponIcon({
  name,
  className = "",
  active,
  instance,
}: {
  name: string;
  className?: string;
  active?: boolean;
  instance?: string;
}) {
  const iconName = name.toLowerCase().replace(/^weapon_/, "");
  const rosterPistol =
    (className === "primary" || className === "secondary") &&
    pistolNames.has(iconName);
  return (
    <img
      className={`weapon-icon ${className}`}
      src={
        rosterPistol
          ? `/assets/marks/weapons/${iconName}.svg`
          : `/assets/logos/weapons/${/^[a-z0-9_]+$/i.test(name) ? name : "knife"}.svg`
      }
      alt={name}
      data-equipped={name}
      data-active={active}
      data-instance={instance}
      onLoad={(e) => {
        e.currentTarget.style.visibility = "";
      }}
      onError={(e) => {
        e.currentTarget.style.visibility = "hidden";
      }}
    />
  );
}
const primaryTypes = new Set([
  "rifle",
  "sniperrifle",
  "smg",
  "submachinegun",
  "shotgun",
  "machinegun",
]);
const primaryNames = new Set([
  "ak47",
  "aug",
  "bizon",
  "famas",
  "galilar",
  "m4a1",
  "m4a1_silencer",
  "mac10",
  "mp5sd",
  "mp7",
  "mp9",
  "p90",
  "ump45",
  "awp",
  "g3sg1",
  "scar20",
  "ssg08",
  "mag7",
  "nova",
  "sawedoff",
  "xm1014",
  "m249",
  "negev",
  "sg556",
]);
const pistolNames = new Set([
  "deagle",
  "elite",
  "fiveseven",
  "glock",
  "hkp2000",
  "p250",
  "revolver",
  "tec9",
  "usp_silencer",
  "cz75a",
]);
const weaponName = (weapon: Weapon) =>
  weapon.name.toLowerCase().replace(/^weapon_/, "");
const weaponType = (weapon: Weapon) =>
  weapon.type.toLowerCase().replace(/[^a-z]/g, "");
const isPrimary = (weapon: Weapon) =>
  primaryTypes.has(weaponType(weapon)) || primaryNames.has(weaponName(weapon));
const isPistol = (weapon: Weapon) =>
  weaponType(weapon) === "pistol" || pistolNames.has(weaponName(weapon));
// 侧栏主位优先展示主武器，缺少主武器时改用手枪。同一类有多个候选时优先展示正在使用的武器。
export function selectRosterWeapon(weapons: Weapon[]) {
  const primary = weapons.filter(isPrimary);
  if (primary.length) return primary.find((w) => w.active) || primary[0];
  const pistols = weapons.filter(isPistol);
  return pistols.find((w) => w.active) || pistols[0];
}
export function selectEquipmentWeapons(weapons: Weapon[]) {
  return {
    primary: weapons.find(isPrimary),
    secondary: weapons.find(isPistol),
  };
}
export function sortRosterGrenades(weapons: Weapon[]) {
  return grenadeSlots(weapons);
}
const PlayerRow = memo(
  function PlayerRow({
    player: p,
    name,
    avatar,
    observed,
    color,
    action,
    roundKey,
    layoutId,
  }: {
    player: Player;
    name: string;
    avatar: string;
    observed: boolean;
    color: string;
    action: string;
    roundKey: string;
    layoutId: string;
  }) {
    const canvas = useSettings().canvas;
    // 投掷物槽位跨数据包持续跟踪，回合、选手或存活状态变更时重置。
    const grenadeTracker = useRef(new GrenadeSlots());
    const grenades = grenadeTracker.current.update(
      p.weapons,
      `${roundKey}:${p.id}:${p.hp > 0}`,
    );
    const weapon = selectRosterWeapon(p.weapons);
    const pistols =
      weapon && isPrimary(weapon) ? p.weapons.filter(isPistol) : [];
    const secondary = pistols.find((w) => w.active) || pistols[0];
    const carriesC4 = p.weapons.some(
      (w) => weaponName(w) === "c4" || weaponType(w) === "c4",
    );
    return (
      <div
        className={`player-row ${p.hp <= 0 ? "dead" : ""} ${observed ? "observed" : ""}`}
        style={{ "--team": color } as React.CSSProperties}
        data-steamid={p.id}
        data-action={p.hp > 0 ? action : ""}
        data-smoked={p.hp > 0 && p.smoked > 0}
        data-flashed={p.hp > 0 && p.flashed > 0}
        data-burning={p.hp > 0 && p.burning > 0}
      >
        <div
          className="player-fill"
          style={{
            width: `${Math.min(100, Math.max(0, p.hp))}%`,
            transform: "none",
          }}
        />
        <DamageTrail value={p.hp} />
        {p.hp > 0 && (
          <>
            <PlayerAction action={action} />
            <PlayerSmoke amount={p.smoked} />
            <PlayerFire amount={p.burning} />
            <PlayerFlash amount={p.flashed} />
          </>
        )}
        <span className="player-slot">{p.slot === 9 ? 0 : p.slot + 1}</span>
        <div className="player-info">
          <strong style={name.length > 7 ? { fontSize: 16 } : undefined}>
            {name}
          </strong>
          <span className="player-kd">
            <Crosshair size={13} />
            {p.kills}
            <DeathIcon size={13} />
            {p.deaths}
          </span>
          <span className="player-money">${p.money.toLocaleString()}</span>
        </div>
        {avatar && <img className="player-portrait" src={avatar} alt="" />}
        <div className="player-loadout">
          {weapon && (
            <WeaponIcon
              name={weapon.name}
              className="primary"
              active={weapon.active}
            />
          )}
          <div className="player-tools" data-has-secondary={!!secondary}>
            <div className="player-grenades">
              {grenades.slice(0, 4).map((w, i) => (
                <WeaponIcon
                  key={w.instance}
                  name={w.name}
                  active={w.active}
                  instance={w.instance}
                />
              ))}
            </div>
            {secondary && (
              <WeaponIcon
                name={secondary.name}
                className="secondary"
                active={secondary.active}
              />
            )}
          </div>
        </div>
        <div className="player-hp">
          <b className={p.hp > 0 ? "player-hp-value" : "player-death-value"}>
            {p.hp > 0 ? p.hp : <span className="death-mark">×</span>}
          </b>
          {p.hp > 0 && (
            <div
              className="player-equipment"
              data-count={
                Number(carriesC4) + Number(p.defuse) + Number(p.armor > 0)
              }
              aria-label="随身装备"
            >
              {carriesC4 && <WeaponIcon name="c4" />}
              {p.defuse && <WeaponIcon name="defuser" />}
              {p.armor > 0 && (
                <img
                  className="armor-icon"
                  src={
                    p.helmet
                      ? "/assets/marks/armor-helmet.svg"
                      : "/assets/marks/armor-shell.svg"
                  }
                  alt={p.helmet ? "护甲与头盔" : "护甲"}
                />
              )}
            </div>
          )}
        </div>
        <span className="canvas-roster-ammo" hidden={!canvas?.nodes?.[`${layoutId}.ammo`]}>{weapon ? `${weapon.ammo} / ${weapon.reserve}` : '—'}</span>
        {p.roundKills > 0 && (
          <div className="round-frags" key={p.roundKills}>
            {"★".repeat(Math.min(5, p.roundKills))}
          </div>
        )}
      </div>
    );
  },
  (a, b) =>
    a.name === b.name &&
    a.avatar === b.avatar &&
    a.observed === b.observed &&
    a.color === b.color &&
    a.action === b.action &&
    a.roundKey === b.roundKey &&
    a.layoutId === b.layoutId &&
    [
      "hp",
      "armor",
      "helmet",
      "smoked",
      "flashed",
      "burning",
      "money",
      "kills",
      "deaths",
      "roundKills",
      "defuse",
      "weapons",
    ].every(
      (k) =>
        JSON.stringify(a.player[k as keyof Player]) ===
        JSON.stringify(b.player[k as keyof Player]),
    ),
);
export function Roster({
  team,
  align,
}: {
  team: Team;
  align: "left" | "right";
}) {
  const m = useMatch(),
    s = useSettings();
  const hideDefaultAvatars = s.focus?.hideDefaultAvatar && s.focus?.hideRosterDefaultAvatars;
  return (
    <section
      className={`roster ${align}`}
      data-side={team.side}
      style={{ "--team": sideColor(s, team.side) } as React.CSSProperties}
    >
      <div className="roster-label">{team.name}</div>
      <div className="roster-players">
        {m.players
          .filter((p) => p.team === team.side)
          .slice(0, 5)
          .map((p, index) => {
            const who = identity(s, p);
            return <PlayerRow
              key={p.id}
              player={p}
              layoutId={`${align === 'left' ? 'rosterLeft' : 'rosterRight'}.player${index + 1}`}
              name={who.name}
              avatar={hideDefaultAvatars && !who.hasAvatar ? "" : who.avatar}
              observed={m.observed === p.id}
              color={sideColor(s, team.side)}
              roundKey={`${m.map}:${m.round}`}
              action={
                m.bomb?.player === p.id &&
                ["planting", "defusing"].includes(m.bomb.state)
                  ? m.bomb.state
                  : ""
              }
            />;
          })}
      </div>
    </section>
  );
}
