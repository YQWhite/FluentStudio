import "../styles/map-veto-scene.css";

export function MapVetoBackdrop() {
  return (
    <div className="bp-backdrop" aria-hidden="true">
      <div className="bp-liquid">
        <div className="bp-flow-sheet bp-flow-upper" />
        <div className="bp-flow-sheet bp-flow-lower" />
      </div>
    </div>
  );
}
