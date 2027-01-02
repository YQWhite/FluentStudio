import '../styles/technical-pause.css';

export function TechnicalPauseClock() {
  return <div className="score-technical-pause" role="status" aria-label="技术暂停">
    <span className="score-technical-label"><span>TECH</span><span>PAUSE</span></span>
    <svg className="score-technical-plug" viewBox="0 0 64 20" aria-hidden="true" fill="currentColor">
      <g className="technical-plug-left">
        <path d="M1 8.5h11v3H1zM11 4h7a6 6 0 0 1 6 6 6 6 0 0 1-6 6h-7z" />
        <path d="M23 6h6v2h-6zM23 12h6v2h-6z" />
      </g>
      <g className="technical-plug-right">
        <path d="M52 8.5h11v3H52zM40 4h7a6 6 0 0 1 6 6 6 6 0 0 1-6 6h-7z" />
      </g>
    </svg>
  </div>;
}
