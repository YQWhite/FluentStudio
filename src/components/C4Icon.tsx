import reference from "../../shared/c4-reference.json";
export const plantCode = "7355608";
// Keep the installed icon at its final colour when the planting state leaves;
// removing a CSS colour animation must never reveal an inherited white frame.
export function c4Color(armed: number) {
  const amount = Math.min(1, Math.max(0, armed));
  const white = [241, 244, 238],
    red = [237, 20, 32];
  return `rgb(${white.map((value, i) => Math.round(value + (red[i] - value) * amount)).join(", ")})`;
}
export function C4Icon({
  planting = false,
  progress = 0,
}: {
  planting?: boolean;
  progress?: number;
}) {
  const inputProgress = Math.min(1, Math.max(0, progress));
  // A completed third of the planting sequence fills one display cell. Starting
  // the first key does not count as an already completed display segment.
  const filledCells = planting
    ? Math.min(3, Math.floor(inputProgress * 3 + Number.EPSILON))
    : 3;
  const index = Math.min(
    plantCode.length - 1,
    Math.floor(inputProgress * plantCode.length),
  );
  const pressed = planting && inputProgress < 1 ? plantCode[index] : "";
  return (
    <svg
      className="bomb-icon"
      viewBox={reference.viewBox.join(" ")}
      aria-hidden="true"
      style={{ color: c4Color(planting ? inputProgress : 1) }}
      data-code-step={planting ? index : undefined}
    >
      <path fill="currentColor" d={reference.path} />
      <g className="c4-input-progress" data-filled-count={filledCells}>
        {[42, 56, 70].map((x, cell) => (
          <rect
            key={cell}
            className="c4-input-cell"
            data-filled={cell < filledCells}
            x={x}
            y={24}
            width={8}
            height={8}
            fill={cell < filledCells ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth={0.9}
          />
        ))}
      </g>
      {"123456789*0#".split("").map((digit, i) => (
        <rect
          key={`${digit}:${pressed === digit ? index : "rest"}`}
          className={`c4-key ${pressed === digit ? "is-pressed" : ""}`}
          data-digit={digit}
          x={reference.columns[i % 3]}
          y={reference.rows[Math.floor(i / 3)]}
          width={reference.keySize}
          height={reference.keySize}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
