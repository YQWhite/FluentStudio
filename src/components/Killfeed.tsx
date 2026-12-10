import { Crosshair } from "lucide-react";
import { useEffect, useState } from "react";
import { resolveIdentity } from "../../shared/library.mjs";
import { sideColor } from "../hud/identity";
import { Presence } from "../hud/motion";
import { useEvents, useSettings } from "../state/store";
import type { KillEvent } from "../types";
import { WeaponIcon } from "./Roster";
export function Killfeed() {
  const events = useEvents(),
    s = useSettings(),
    [retained, setRetained] = useState<KillEvent[]>(events);
  // 暂留刚从事件流移除的条目，给 Presence 留出退场时间。保留列表先按最近六条裁剪。
  useEffect(() => {
    setRetained((previous) =>
      [
        ...previous.filter((p) => !events.some((e) => e.id === p.id)),
        ...events,
      ].slice(-6),
    );
    const timer = setTimeout(() => setRetained(events), 320);
    return () => clearTimeout(timer);
  }, [events]);
  return (
    <div className="killfeed">
      {retained.map((event) => (
        <Presence
          key={event.id}
          visible={events.some((e) => e.id === event.id)}
          className="killfeed-row"
        >
          <span style={{ color: sideColor(s, event.attacker.team) }}>
            {resolveIdentity(s, event.attacker).name}
            {event.assist && (
              <small> + {resolveIdentity(s, event.assist).name}</small>
            )}
          </span>
          <WeaponIcon name={event.weapon} />
          {event.headshot && <Crosshair size={16} />}
          <span style={{ color: sideColor(s, event.victim.team) }}>
            {resolveIdentity(s, event.victim).name}
          </span>
        </Presence>
      ))}
    </div>
  );
}
