/** The instruments around the map: finding, filtering, zooming, the key, and how the map is made. */
import { Search } from "lucide-react";
import { type CSSProperties, useDeferredValue, useEffect, useId, useRef, useState } from "react";
import { transparentKind } from "@/chain/address";
import { formatCompact, formatFlux, ZAT_PER_FLUX } from "@/chain/units";
import { MAX_ZOOM, MIN_ZOOM } from "@/constellation/camera";
import { shortAddress } from "@/constellation/look";
import { Scene } from "@/constellation/scene";
import type { Session, Snapshot } from "@/constellation/session";
import type { Stage } from "@/constellation/stage";
import { addressLabel } from "@/lib/labels";
import { cx, HexMark } from "@/ui/primitives";
import s from "./map.module.css";
import { coverageLine, nameOf } from "./words";

/** Finds an address on the map, or starts a new map from one that is not on it. */
export function Finder({
  snapshot,
  onGoTo,
  onStart,
}: {
  snapshot: Snapshot;
  onGoTo: (id: string) => void;
  onStart: (address: string) => void;
}) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const list = useId();
  const needle = useDeferredValue(text.trim());
  const hits = needle ? findStars(snapshot, needle) : [];
  const elsewhere = needle !== "" && transparentKind(needle) !== null && !hits.includes(needle);
  const options = [
    ...hits.map((id) => ({ id, go: () => onGoTo(id), note: snapshot.structure.foldOf.has(id) ? "Folded" : "" })),
    ...(elsewhere ? [{ id: needle, go: () => onStart(needle), note: "Start a new map here" }] : []),
  ];
  const selected = Math.min(active, Math.max(0, options.length - 1));
  const choose = (index: number) => {
    options[index]?.go();
    setText("");
    setOpen(false);
  };
  return (
    <div className={s.finder}>
      <Search size={14} aria-hidden="true" />
      <input
        className={cx("mono", s.finderInput)}
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={list}
        aria-activedescendant={open && options.length > 0 ? `${list}-${selected}` : undefined}
        aria-label="Find an address on the map"
        placeholder="Find an address"
        spellCheck={false}
        autoComplete="off"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(event) => {
          const n = Math.max(1, options.length);
          if (event.key === "ArrowDown") setActive((selected + 1) % n);
          else if (event.key === "ArrowUp") setActive((selected - 1 + n) % n);
          else if (event.key === "Enter") choose(selected);
          else if (event.key === "Escape") setOpen(false);
          else return;
          event.preventDefault();
        }}
      />
      {open && needle && (
        <div id={list} role="listbox" aria-label="Matches" className={s.finderList}>
          {options.map((option, i) => (
            <button
              key={option.id}
              id={`${list}-${i}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === selected}
              className={s.finderOption}
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => setActive(i)}
              onClick={() => choose(i)}
            >
              <span className="mono">{addressLabel(option.id) ?? shortAddress(option.id)}</span>
              <span className={s.faint}>{option.note}</span>
            </button>
          ))}
          {options.length === 0 && (
            <p className={s.finderNone}>Not on this map. Paste a whole address to start from it.</p>
          )}
        </div>
      )}
    </div>
  );
}

function findStars({ structure }: Snapshot, needle: string): string[] {
  const low = needle.toLowerCase();
  const matches = (id: string) =>
    id.toLowerCase().includes(low) || (addressLabel(id)?.toLowerCase().includes(low) ?? false);
  const stars = structure.stars.filter((star) => star.kind === "address" && matches(star.id)).map((star) => star.id);
  return [...stars, ...[...structure.foldOf.keys()].filter(matches)].slice(0, 7);
}

const MINIMUMS = [0, 1, 10, 100, 1000, 10_000, 100_000];

export function Filters({ session, snapshot }: { session: Session; snapshot: Snapshot }) {
  const { filter, rewards } = snapshot;
  const step = MINIMUMS.findIndex((flux) => BigInt(flux) * ZAT_PER_FLUX >= filter.min);
  const id = useId();
  return (
    <div className={s.filters}>
      <button
        type="button"
        role="switch"
        aria-checked={rewards}
        className={s.switch}
        onClick={() => session.setRewards(!rewards)}
      >
        <HexMark color="currentColor" size={11} filled={rewards} />
        Block rewards
      </button>
      <label className={s.minimum} htmlFor={id}>
        <span>
          Hide under <strong>{step > 0 ? `${formatCompact(MINIMUMS[step]!)} FLUX` : "nothing"}</strong>
        </span>
        <input
          id={id}
          type="range"
          className={s.scale}
          min={0}
          max={MINIMUMS.length - 1}
          step={1}
          value={Math.max(0, step)}
          aria-valuetext={step > 0 ? `${formatFlux(BigInt(MINIMUMS[step]!) * ZAT_PER_FLUX)} FLUX` : "nothing"}
          style={{ "--steps": MINIMUMS.length - 1 } as CSSProperties}
          onChange={(event) =>
            session.setFilter({ min: BigInt(MINIMUMS[Number(event.target.value)] ?? 0) * ZAT_PER_FLUX })
          }
        />
      </label>
    </div>
  );
}

/** A graduated scale with a hexagon at the present zoom. */
export function ZoomScale({ stage }: { stage: Stage }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The view moves on its own, so the scale follows it instead of driving it.
    const timer = setInterval(() => {
      if (input.current && document.activeElement !== input.current) {
        input.current.value = String(Math.log2(stage.camera.zoom));
      }
    }, 90);
    return () => clearInterval(timer);
  }, [stage]);
  return (
    <div className={s.zoom}>
      <button type="button" aria-label="Zoom in" onClick={() => stage.zoomBy(1.5)}>
        +
      </button>
      <input
        ref={input}
        type="range"
        className={s.zoomScale}
        aria-label="Zoom"
        min={Math.log2(MIN_ZOOM)}
        max={Math.log2(MAX_ZOOM)}
        step={0.01}
        defaultValue={0}
        onChange={(event) => stage.zoomBy(2 ** Number(event.target.value) / stage.camera.zoom)}
      />
      <button type="button" aria-label="Zoom out" onClick={() => stage.zoomBy(1 / 1.5)}>
        −
      </button>
    </div>
  );
}

const hexPoints = (x: number, y: number, r: number) =>
  [0, 1, 2, 3, 4, 5]
    .map((i) => `${x + r * Math.cos((i * Math.PI) / 3)},${y + r * Math.sin((i * Math.PI) / 3)}`)
    .join(" ");

/** The key, as on a star atlas: marks on the left, what they mean on the right. */
export function Key({ snapshot }: { snapshot: Snapshot }) {
  const reference = Scene.reference(snapshot);
  const name = nameOf(snapshot, reference);
  // Sides only mean something around the centre.
  const [before, after] =
    reference !== snapshot.focus
      ? ["", ""]
      : snapshot.axis === "x"
        ? [", from the left", ", to the right"]
        : [", from above", ", downwards"];
  return (
    <dl className={s.key}>
      <div>
        <dt>
          <svg viewBox="0 0 44 12" aria-hidden="true">
            <path d="M1 3.6 43 6 1 8.4z" fill="var(--viz-1)" />
          </svg>
        </dt>
        <dd>
          Received by {name}
          {before}
        </dd>
      </div>
      <div>
        <dt>
          <svg viewBox="0 0 44 12" aria-hidden="true">
            <path d="M1 3.6 43 6 1 8.4z" fill="var(--viz-2)" />
          </svg>
        </dt>
        <dd>
          Sent by {name}
          {after}
        </dd>
      </div>
      <div>
        <dt>
          <svg viewBox="0 0 44 12" aria-hidden="true">
            {[2.2, 3.8, 5.6].map((r, i) => (
              <polygon key={r} points={hexPoints(5 + i * 15, 6, r)} fill="var(--accent-400)" />
            ))}
          </svg>
        </dt>
        <dd>Larger: more FLUX exchanged</dd>
      </div>
      <div>
        <dt className={s.greek} aria-hidden="true">
          α β γ
        </dt>
        <dd>The centre's largest, in order</dd>
      </div>
      <div>
        <dt>
          <svg viewBox="0 0 44 12" aria-hidden="true">
            {[1, 0.55, 0.22].map((alpha, i) => (
              <polygon key={alpha} points={hexPoints(5 + i * 17, 6, 4)} fill="var(--accent-300)" opacity={alpha} />
            ))}
          </svg>
        </dt>
        <dd>Bright and close: dealt recently</dd>
      </div>
      <div>
        <dt>
          <svg viewBox="0 0 44 12" aria-hidden="true">
            <polygon points={hexPoints(22, 6, 3.4)} fill="var(--accent-300)" />
            {[
              [7, 7.5, "stratus"],
              [15, 3, "nimbus"],
              [31, 9, "cumulus"],
              [37, 4.5, "cumulus"],
            ].map(([x, y, tier]) => (
              <polygon key={`${x}`} points={hexPoints(Number(x), Number(y), 2)} fill={`var(--tier-${tier})`} />
            ))}
          </svg>
        </dt>
        <dd>In orbit: its FluxNodes, by tier</dd>
      </div>
      <div>
        <dt>
          <svg viewBox="0 0 44 12" aria-hidden="true">
            {[
              [22, 6],
              [16.8, 3],
              [16.8, 9],
              [27.2, 3],
              [27.2, 9],
            ].map(([x, y]) => (
              <polygon key={`${x} ${y}`} points={hexPoints(x!, y!, 2.7)} fill="none" stroke="var(--accent-400)" />
            ))}
          </svg>
        </dt>
        <dd>Cells: smaller addresses, folded</dd>
      </div>
    </dl>
  );
}

/** What the map can and cannot know, one click away. */
export function Provenance({ snapshot }: { snapshot: Snapshot }) {
  const mapped = snapshot.whole.totals.transfers > 0;
  return (
    <div className={s.provenance}>
      <span>
        {coverageLine(snapshot)}.{mapped && <span className={s.aside}> ≈ marks an estimate.</span>}
      </span>
      <details
        className={s.how}
        onBlur={(event) => {
          // Clicking or tabbing elsewhere closes it, as with any menu.
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }}
      >
        <summary>How this map is made</summary>
        <div className={s.howText}>
          <p>
            Every expanded star is read from its own history, newest first. Older payments are missing until you read
            further back, in the star's details.
          </p>
          <p>
            The data names at most four addresses on the other side of a transaction. When there are several, the amount
            is split evenly between them. That is an estimate, marked ≈, and it becomes exact once the other side is
            expanded too.
          </p>
          <p>
            Shielded payments hide who is on the other side. Change that returns to the sender is left out. Bar heights
            on the timeline follow the square root of the amount.
          </p>
          <p className={s.keys}>
            <kbd>← ↑ ↓ →</kbd> next star <kbd>Enter</kbd> expand <kbd>C</kbd> make centre <kbd>+ −</kbd> zoom{" "}
            <kbd>0</kbd> fit <kbd>Space</kbd> play
          </p>
        </div>
      </details>
    </div>
  );
}
