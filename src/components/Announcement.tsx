import { Presence } from "../hud/motion";
import { useSettings } from "../state/store";
import "../styles/broadcast-panels.css";

export function Announcement({visible}:{visible?:boolean} = {}) {
  const s = useSettings();
  return (
    <Presence
      visible={visible ?? s.announcement.visible}
      className="announcement iem-announcement"
    >
      <div className="announcement-brand">
        <img src="/assets/marks/fluent-tight.svg" alt="Fluent Observer" />
      </div>
      <div className="announcement-content">
        <span className="announcement-event" title={s.event}>
          {s.event}
        </span>
        <strong className="announcement-title" title={s.announcement.title}>
          {s.announcement.title}
        </strong>
        <p className="announcement-subtitle" title={s.announcement.subtitle}>
          {s.announcement.subtitle}
        </p>
      </div>
    </Presence>
  );
}
