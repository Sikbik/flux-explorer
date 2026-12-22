import s from "./boot.module.css";

/** Shown while the data source is chosen: the network's hexagon assembling. */
const CELLS = [0, 1, 2, 3, 4, 5];

export function BootScreen({ error }: { error?: unknown }) {
  return (
    <div className={s.boot} role="status" aria-live="polite">
      <svg className={s.mark} viewBox="-60 -60 120 120" aria-hidden="true">
        {CELLS.map((i) => (
          <path
            key={i}
            className={s.cell}
            style={{ animationDelay: `${i * 120}ms` }}
            transform={`rotate(${i * 60}) translate(0 -30)`}
            d="M0 -13 11.3 -6.5v13L0 13 -11.3 6.5v-13z"
          />
        ))}
        <path className={s.core} d="M0 -15 13 -7.5v15L0 15 -13 7.5v-15z" />
      </svg>
      <p className={s.text}>{error ? "Could not start the explorer" : "Connecting to the Flux network"}</p>
      {error ? <p className={s.detail}>{error instanceof Error ? error.message : String(error)}</p> : null}
    </div>
  );
}
