import { memo, useEffect, useRef, useState } from "react";
import { Presence } from "../hud/motion";

const utilityPresenceMs = 850;

// The puff starts under the portrait and fans out below the inventory.
export const PlayerSmoke = memo(function PlayerSmoke({
  amount,
}: {
  amount: number;
}) {
  return (
    <Presence
      visible={amount > 0}
      className="player-smoke player-utility-cloud"
      duration={utilityPresenceMs}
    >
      <svg viewBox="0 0 176 64" role="img" aria-label="烟雾遮挡">
        <g fill="var(--utility-tone)">
          <path
            className="player-smoke-plume smoke-back"
            d="M4 64C6 56 16 51 27 51C28 40 40 31 52 34C53 22 64 15 73 18C74 10 79 6 88 6C98 6 106 13 108 21C121 17 135 27 137 38C149 36 158 43 159 50C167 50 173 57 174 64Z"
          />
          <path
            className="player-smoke-plume smoke-front"
            fill="var(--utility-highlight)"
            d="M12 64C19 57 29 54 40 56C44 45 55 40 66 44C69 34 80 27 90 31C100 24 114 32 117 41C128 37 141 44 142 51C153 51 162 57 168 64Z"
          />
        </g>
      </svg>
    </Presence>
  );
});

export const PlayerFire = memo(function PlayerFire({
  amount,
}: {
  amount: number;
}) {
  return (
    <Presence
      visible={amount > 0}
      className="player-fire player-utility-cloud"
      duration={utilityPresenceMs}
    >
      <svg viewBox="0 0 176 56" role="img" aria-label="燃烧状态">
        <path
          className="player-fire-flame"
          fill="var(--utility-tone)"
          d="M6 56C17 52 22 45 23 39C24 31 20 25 25 18C26 27 36 30 36 39C43 38 48 32 48 25C47 15 52 9 59 5C55 15 66 22 66 34C72 31 73 27 74 22C90 31 86 39 97 42C106 38 109 34 108 27C105 21 111 13 118 10C116 21 126 25 125 36C135 31 140 22 135 14C150 19 149 32 146 40C155 40 164 48 170 56Z"
        />
        <path
          className="player-fire-core"
          fill="var(--utility-highlight)"
          d="M17 56C23 53 29 51 31 44C35 50 45 49 50 42C51 35 56 30 61 28C59 38 67 40 68 46C77 44 80 47 86 51C97 55 106 47 111 42C114 37 113 33 119 30C119 41 129 43 127 49C136 49 140 44 144 42C144 49 151 52 159 56Z"
        />
        <g className="player-fire-lifts" fill="var(--utility-highlight)" aria-hidden="true">
          <g transform="translate(29 55)">
            <path className="player-fire-lift lift-left" d="M0 0C-10-2-13-9-9-17C-6-24 0-25 1-32C8-25 4-19 8-15C13-8 8-1 0 0Z" />
          </g>
          <g transform="translate(47 55)">
            <path className="player-fire-lift lift-inner" d="M0 0C-8-2-10-8-6-14C-2-19 2-23 1-29C6-24 8-18 5-13C10-6 7-1 0 0Z" />
          </g>
          <g transform="translate(130 55)">
            <path className="player-fire-lift lift-right" d="M0 0C-9-2-12-8-7-15C-2-23-5-26-3-32C0-25 8-23 7-16C16-10 10-1 0 0Z" />
          </g>
          <g transform="translate(148 55)">
            <path className="player-fire-lift lift-outer" d="M0 0C-8-1-10-7-6-13C-3-17 2-20 1-25C7-20 7-15 5-11C10-5 7-1 0 0Z" />
          </g>
        </g>
        <g fill="var(--utility-highlight)">
          <path
            className="player-fire-fragment flame-left"
            d="M16 27C13 24 15 21 19 18C18 23 21 24 16 27Z"
          />
          <path
            className="player-fire-fragment flame-middle"
            d="M42 20C39 16 42 12 46 9C45 14 48 16 42 20Z"
          />
          <path
            className="player-fire-fragment flame-right"
            d="M157 26C152 22 157 18 158 15C158 21 163 23 157 26Z"
          />
        </g>
      </svg>
    </Presence>
  );
});

export const PlayerAction = memo(function PlayerAction({
  action,
}: {
  action: string;
}) {
  return (
    <>
      {(["planting", "defusing"] as const).map((kind) => (
        <Presence
          key={kind}
          visible={action === kind}
          className={`player-action action-${kind}`}
          duration={300}
        >
          <span
            className="player-action-icon"
            data-action-icon={kind}
            role="img"
            aria-label={kind === "planting" ? "正在安装C4" : "正在拆除C4"}
          />
        </Presence>
      ))}
    </>
  );
});

export const PlayerFlash = memo(function PlayerFlash({
  amount,
}: {
  amount: number;
}) {
  // The sidebar communicates blindness status. The real observer feed can
  // report only 1, so do not attenuate that to 1/255 of a full flash. Keep the
  // visible peak and release independent of the feed's numeric scale.
  const strength = Number.isFinite(amount) && amount > 0 ? 1 : 0;
  const previous = useRef(0);
  const heldStrength = useRef(strength);
  const holdUntil = useRef(0);
  const [flash, setFlash] = useState({ strength, rising: strength > 0 });
  useEffect(() => {
    const now = performance.now();
    const rising = strength > previous.current;
    previous.current = strength;
    if (rising) {
      const peak =
        now < holdUntil.current
          ? Math.max(strength, heldStrength.current)
          : strength;
      holdUntil.current = now + 250;
      heldStrength.current = peak;
      setFlash({ strength: peak, rising: true });
      return;
    }
    const release = () => {
      heldStrength.current = strength;
      setFlash({ strength, rising: false });
    };
    const remainingHold = holdUntil.current - now;
    if (remainingHold <= 0) {
      release();
      return;
    }
    const timer = window.setTimeout(release, remainingHold);
    return () => window.clearTimeout(timer);
  }, [strength]);
  return (
    <span
      className="player-blind"
      data-rising={flash.rising}
      aria-hidden="true"
      aria-label="闪光致盲"
      style={{
        opacity: flash.strength,
        transitionDuration: flash.rising ? ".08s" : "1.3s",
      }}
    />
  );
});
