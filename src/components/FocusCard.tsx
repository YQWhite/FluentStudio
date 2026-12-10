import { identity, sideColor } from "../hud/identity";
import { useMatch, useSettings } from "../state/store";
import { WeaponIcon } from "./Roster";
import { DamageTrail } from "../hud/motion";
import "../styles/players.css";
import { PlayerCameraDeck } from "./PlayerCameraDeck";
import "../styles/focus-settings.css";
export function FocusCard({ replay = false }: { replay?: boolean } = {}) {
  const m = useMatch(),
    s = useSettings(),
    p = m.players.find((p) => p.id === m.observed);
  const who = p ? identity(s, p) : null,
    weapon = p?.weapons.find((w) => w.active),
    hideImages = !!s.focus?.hideDefaultAvatar && !who?.hasAvatar;
  // Free camera has no observed player. Hide the card while keeping the match's
  // preloaded receivers mounted so first-person return reuses their connections.
  return (
    <div
      className="focus-card"
      data-ui-node="focus"
      data-steamid={p?.id}
      hidden={!p}
      style={
        {
          "--team": p ? sideColor(s, p.team) : "transparent",
        } as React.CSSProperties
      }
    >
      <div className="focus-content">
        {!replay && <div className="focus-camera" data-ui-node="focus.camera">
          <PlayerCameraDeck
            players={m.players}
            observed={p?.id || ""}
            settings={s}
            avatar={who?.avatar || "/assets/logos/player_CT_default.png"}
            showAvatar={s.focus?.showAvatar !== false && !hideImages}
            showAvatarBackground={s.focus?.showAvatarBackground !== false}
          />
        </div>}
        {p && who?.portrait && s.focus?.showPortrait !== false && !hideImages && (
          <img
            className="focus-portrait"
            data-ui-node="focus.portrait"
            src={who.portrait}
            alt=""
          />
        )}
        {p && who && (
          <div className="focus-bar" data-ui-node="focus.bar">
            <DamageTrail key={p.id} value={p.hp} />
            <b className="focus-hp" data-ui-node="focus.hp">
              {p.hp}
            </b>
            <strong data-ui-node="focus.name">{who.name}</strong>
            <span className="focus-ammo" data-ui-node="focus.ammo">
              {weapon && (
                <>
                  <span className="focus-weapon" data-ui-node="focus.weapon">
                    <WeaponIcon name={weapon.name} />
                  </span>
                  <b key={weapon.ammo}>{weapon.ammo}</b>
                  <small>/{weapon.reserve}</small>
                </>
              )}
            </span>
            <i
              style={{
                width: `${Math.min(100, Math.max(0, p.hp))}%`,
                transform: "none",
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
