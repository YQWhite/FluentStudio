import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
// 短时间内连续掉血时合并仍在显示的损伤范围，恢复血量或死亡时清除拖尾。
export function DamageTrail({ value }: { value: number }) {
  type Hit = { id: number; to: number; delta: number; expires: number };
  const health = Math.min(100, Math.max(0, value));
  const previous = useRef(health),
    sequence = useRef(0);
  const [hit, setHit] = useState<Hit | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    const delta = before - health;
    if (health > 0 && delta > 0) {
      const now = performance.now();
      const id = ++sequence.current;
      setHit((old) => {
        const from =
          old && old.expires > now
            ? Math.max(before, old.to + old.delta)
            : before;
        return { id, to: health, delta: from - health, expires: now + 2200 };
      });
    } else if (health > before || health <= 0) setHit(null);
    previous.current = health;
  }, [health]);
  useEffect(() => {
    if (!hit) return;
    const timer = setTimeout(
      () => setHit((current) => (current?.id === hit.id ? null : current)),
      Math.max(1, Math.ceil(hit.expires - performance.now())),
    );
    return () => clearTimeout(timer);
  }, [hit]);
  return hit ? (
    <div className="damage-trail-layer" aria-hidden="true">
      <span
        key={hit.id}
        className="damage-trail"
        style={
          {
            "--damage-position": `${hit.to}%`,
            "--damage-width": `${hit.delta}%`,
          } as CSSProperties
        }
      />
    </div>
  ) : null;
}
export function RollingNumber({
  value,
  className = "",
}: {
  value: number | string;
  className?: string;
}) {
  const previous = useRef(value);
  const [old, setOld] = useState(value);
  useEffect(() => {
    setOld(previous.current);
    previous.current = value;
  }, [value]);
  return (
    <span className={`rolling-number ${className}`}>
      <span className="number-measure">{value}</span>
      <span
        key={String(value)}
        className={old === value ? "number-static" : "number-reel"}
      >
        <span aria-hidden="true">{old}</span>
        <span>{value}</span>
      </span>
    </span>
  );
}
// 退场期间保留最后一次可见的内容，让动画播完。keepMounted 用于隐藏时仍需保留内部状态的组件。
export function Presence({
  visible,
  children,
  className = "",
  duration = 300,
  keepMounted = false,
}: {
  visible: boolean;
  children: ReactNode;
  className?: string;
  duration?: number;
  keepMounted?: boolean;
}) {
  const [mounted, setMounted] = useState(visible);
  const last = useRef(children);
  if (visible) last.current = children;
  useEffect(() => {
    if (visible) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), duration);
    return () => clearTimeout(timer);
  }, [visible, duration]);
  return mounted || keepMounted ? (
    <div
      className={`${className} ${visible ? "is-present" : "is-leaving"}`}
      aria-hidden={!visible}
      style={!mounted ? { display: "none" } : undefined}
    >
      {visible ? children : last.current}
    </div>
  ) : null;
}
export function useValueFlash(value: number, enabled = true) {
  const before = useRef(value);
  const [key, setKey] = useState(0);
  useEffect(() => {
    if (enabled && value < before.current) setKey((k) => k + 1);
    before.current = value;
  }, [value, enabled]);
  return key;
}
