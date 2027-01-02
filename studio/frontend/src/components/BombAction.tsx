export function BombAction({
  remaining,
  duration,
}: {
  remaining: number;
  duration: number;
}) {
  return (
    <div
      className="defuse-countdown"
      role="progressbar"
      aria-label="拆除炸弹倒计时"
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={Math.max(0, Math.round(remaining * 10) / 10)}
    >
      <span
        style={{
          transform: `scaleX(${Math.max(0, Math.min(1, remaining / duration))})`,
        }}
      />
    </div>
  );
}
