/** The instruments around the map: finding, filtering, zooming, the key, and how the map is made. */
import { Search } from "lucide-react";
import { type CSSProperties, type ReactNode, useDeferredValue, useEffect, useId, useRef, useState } from "react";
import { useRegistry } from "@/app/queries";
import { transparentKind } from "@/chain/address";
import { formatCompact, formatCount, formatFlux, ZAT_PER_FLUX } from "@/chain/units";
import { MAX_ZOOM, MIN_ZOOM } from "@/constellation/camera";
import { MAX_PARTIES } from "@/constellation/ledger";
import { fleetSize, shortAddress } from "@/constellation/look";
import { Scene } from "@/constellation/scene";
import { BY_NAME, type Session, type Snapshot } from "@/constellation/session";
import type { Stage } from "@/constellation/stage";
import type { Star } from "@/constellation/structure";
import { CROWD } from "@/constellation/walk";
import { addressLabel } from "@/lib/labels";
import { cx, HexMark } from "@/ui/primitives";
import s from "./map.module.css";
import { coverageLine, nameOf } from "./words";

interface Option {
  key: string;
  label: ReactNode;
  note?: ReactNode;
  go: () => void;
}

/** Finds an address on the map. For one that is not there, it finds out how it is connected, or starts a new map. */
export function Finder({
  snapshot,
  focused,
  onGoTo,
  onConnect,
  onStart,
  onClose,
}: {
  snapshot: Snapshot;
  /** it was just opened, so somebody is about to type */
  focused: boolean;
  onGoTo: (id: string) => void;
  /** null where the data source cannot follow the money by itself */
  onConnect: ((address: string) => void) | null;
  onStart: (address: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const list = useId();
  const needle = useDeferredValue(text.trim());
  const hits = needle ? findStars(snapshot, needle) : [];
  const options = hits.map(
    (id): Option => ({
      key: id,
      label: <span className="mono">{nameOf(snapshot, id)}</span>,
      note: snapshot.structure.foldOf.has(id) && "Folded",
      go: () => onGoTo(id),
    }),
  );
  if (needle !== "" && transparentKind(needle) !== null && !hits.includes(needle)) {
    const note = <span className="mono">{shortAddress(needle)}</span>;
    if (onConnect)
      options.push({ key: "connect", label: "See how it is connected", note, go: () => onConnect(needle) });
    options.push({ key: "start", label: "Start a new map from it", note, go: () => onStart(needle) });
  }
  const selected = Math.min(active, Math.max(0, options.length - 1));
  const close = () => {
    setText("");
    setOpen(false);
    onClose();
  };
  const choose = (index: number) => {
    if (!options[index]) return;
    options[index].go();
    close();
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
        // biome-ignore lint/a11y/noAutofocus: it is only there because somebody just asked for it.
        autoFocus={focused}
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
          else if (event.key === "Escape") close();
          else return;
          event.preventDefault();
        }}
      />
      {open && !needle && onConnect && (
        <p className={cx(s.finderList, s.finderNone)}>Paste any address to see how it is connected to this one.</p>
      )}
      {open && needle && (
        <div id={list} role="listbox" aria-label="Matches" className={s.finderList}>
          {options.map((option, i) => (
            <button
              key={option.key}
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
              <span>{option.label}</span>
              <span className={s.faint}>{option.note}</span>
            </button>
          ))}
          {options.length === 0 && <p className={s.finderNone}>Not on this map. Paste the whole address to go on.</p>}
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

const Mark = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 44 12" aria-hidden="true">
    {children}
  </svg>
);

/** The key, as on a star atlas: marks on the left, what they mean on the right. */
export function Key({ snapshot }: { snapshot: Snapshot }) {
  const { focus, trace, layout, structure, fleets } = snapshot;
  const reference = Scene.reference(snapshot);
  const name = nameOf(snapshot, reference);
  const [comes, goes] =
    layout.axis === "x" ? ["comes from the left", "goes to the right"] : ["comes from above", "goes below"];
  // Whoever gave more than they got is among the payers, and the other way round.
  const [received, sent] =
    reference !== focus
      ? [`Received by ${name}`, `Sent by ${name}`]
      : trace.way === "sources"
        ? [`Received: ${comes}`, "Sent back"]
        : trace.way === "destinations"
          ? ["Received back", `Sent: ${goes}`]
          : [`Received: mostly ${comes}`, `Sent: mostly ${goes}`];
  const has = (test: (star: Star) => boolean) => structure.stars.some(test);
  const entries: [mark: ReactNode, meaning: string][] = [
    [<path key="in" d="M1 3.6 43 6 1 8.4z" fill="var(--viz-1)" />, received],
    [<path key="out" d="M1 3.6 43 6 1 8.4z" fill="var(--viz-2)" />, sent],
  ];
  if (trace.hops > 1) {
    entries.push(
      [
        [
          <polygon key="centre" points={hexPoints(5, 6, 3)} fill="var(--text-1)" />,
          ...[13, 25, 37].map((x) => (
            <path key={x} d={`M${x} 0Q${x + 6} 6 ${x} 12`} fill="none" stroke="var(--accent-400)" />
          )),
        ],
        "Orbits: hops from the centre",
      ],
      [<path key="faint" d="M1 9Q22 0 43 6" fill="none" stroke="var(--text-3)" />, "Faint: ties among the others"],
    );
  }
  entries.push(
    [
      [2.2, 3.8, 5.6].map((r, i) => <polygon key={r} points={hexPoints(5 + i * 15, 6, r)} fill="var(--accent-400)" />),
      "Larger: more FLUX exchanged",
    ],
    [
      [1, 0.55, 0.22].map((alpha, i) => (
        <polygon key={alpha} points={hexPoints(5 + i * 17, 6, 4)} fill="var(--accent-300)" opacity={alpha} />
      )),
      "Brighter: dealt more recently",
    ],
  );
  if (has((star) => star.busy)) {
    entries.push([
      [
        <polygon key="star" points={hexPoints(22, 6, 3)} fill="var(--accent-300)" />,
        <circle
          key="dots"
          cx={22}
          cy={6}
          r={6}
          fill="none"
          stroke="var(--accent-300)"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeDasharray="0 3.14"
        />,
      ],
      "Dotted: very busy, not followed",
    ]);
  }
  if (has((star) => fleetSize(fleets.get(star.id)) > 0)) {
    entries.push([
      [
        <polygon key="star" points={hexPoints(22, 6, 3.4)} fill="var(--accent-300)" />,
        ...(
          [
            [7, 7.5, "stratus"],
            [15, 3, "nimbus"],
            [31, 9, "cumulus"],
            [37, 4.5, "cumulus"],
          ] as const
        ).map(([x, y, tier]) => <polygon key={x} points={hexPoints(x, y, 2)} fill={`var(--tier-${tier})`} />),
      ],
      "Around a star: its FluxNodes, by tier",
    ]);
  }
  if (has((star) => star.kind === "fold")) {
    entries.push([
      (
        [
          [22, 6],
          [16.8, 3],
          [16.8, 9],
          [27.2, 3],
          [27.2, 9],
        ] as const
      ).map(([x, y]) => (
        <polygon key={`${x} ${y}`} points={hexPoints(x, y, 2.7)} fill="none" stroke="var(--accent-400)" />
      )),
      "Cells: smaller addresses, folded",
    ]);
  }
  return (
    <dl className={s.key}>
      {entries.map(([mark, meaning]) => (
        <div key={meaning}>
          <dt>
            <Mark>{mark}</Mark>
          </dt>
          <dd>{meaning}</dd>
        </div>
      ))}
      <div>
        <dt className={s.greek} aria-hidden="true">
          α β γ
        </dt>
        <dd>The centre's largest, in order</dd>
      </div>
    </dl>
  );
}

/** What the map can and cannot know, one click away. */
export function Provenance({ session, snapshot, brief }: { session: Session; snapshot: Snapshot; brief: boolean }) {
  const mapped = snapshot.whole.totals.relationships > 0;
  const { hops } = snapshot.trace;
  const cut = snapshot.structure.stars.some(({ circle }) => circle?.newest);
  const { named = 0, total = 0 } = snapshot.structure.stars[0]?.circle ?? {};
  const graph = session.source.capabilities?.graph ?? false;
  const registry = useRegistry();
  return (
    <div className={s.provenance}>
      <span>
        {coverageLine(snapshot, brief)}.{mapped && !brief && " ≈ marks an estimate."}
      </span>
      {registry.isError && !registry.data && (
        <span>{brief ? "No FluxNode list." : "The FluxNode list could not be read, so operators are not marked."}</span>
      )}
      <details
        className={s.how}
        onBlur={(event) => {
          // Clicking or tabbing elsewhere closes it, as with any menu.
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }}
      >
        <summary>How this map is made</summary>
        <dl className={s.howText}>
          {hops > 1 && (
            <>
              <dt>Hops</dt>
              <dd>
                Each orbit is one step further along the money, the largest payments first: back to those who paid the
                payers, and on to those the payees paid. Payments whose dates do not fit are left out.{" "}
                {graph
                  ? "Selecting a star loads the rest of its ties."
                  : "How those on the last orbit dealt with each other is not known."}
              </dd>
              <dt>Busy</dt>
              <dd>
                The map stops at addresses that deal with more than {CROWD} others, such as exchanges. The money of many
                people mixes there.
              </dd>
            </>
          )}
          <dt>Amounts</dt>
          <dd>
            {session.adds
              ? `Sums over ${cut ? "up to 1,000 of the newest transactions" : "the whole history"} of each address. `
              : "Read from the history of each address, newest first, so older payments can be missing. "}
            {named < total &&
              `Of the ${formatCount(total)} addresses the centre dealt with, only the ${formatCount(BY_NAME)} largest are named. `}
            {session.adds
              ? "A payment that several addresses share is split between them in proportion"
              : `The data names at most ${MAX_PARTIES} addresses on the other side of a payment, and it is split evenly between them`}
            , which ≈ marks as an estimate. ≥ marks what may be more, as some payments have dates that were not read.
          </dd>
          <dt>Time</dt>
          <dd>
            {graph
              ? "The timeline and the replay go by month. "
              : session.adds &&
                "Single payments are only read for the centre and for stars you expand. Of the others the first and the last date are known. "}
            Pale bars are averages over a longer time. Bars grow with the square root of the amount, so that small ones
            can be seen.
          </dd>
          <dt>Private</dt>
          <dd>
            Shielded payments hide who is on the other side. Change that returns to the sender is left out everywhere.
          </dd>
          <dt className={s.keys}>Keys</dt>
          <dd className={s.keys}>
            <kbd>← ↑ ↓ →</kbd> next star <kbd>T</kbd> along its trail <kbd>Enter</kbd> expand <kbd>C</kbd> make centre{" "}
            <kbd>1</kbd> to <kbd>4</kbd> hops <kbd>+ −</kbd> zoom <kbd>0</kbd> fit <kbd>Space</kbd> play
          </dd>
        </dl>
      </details>
    </div>
  );
}
