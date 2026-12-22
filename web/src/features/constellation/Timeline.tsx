/**
 * Activity along the horizon: what the star in question received stands above the line, what it sent hangs below.
 * Where only sums are known, the bars are averages and paler. Drag to look at a stretch of time; while history
 * plays, drag to move through it.
 */
import { Pause, Play, Square } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReplayStatus } from "@/constellation/replay";
import { Scene } from "@/constellation/scene";
import type { Session, Snapshot } from "@/constellation/session";
import type { Signal } from "@/constellation/signal";
import type { Stage } from "@/constellation/stage";
import { weigh } from "@/constellation/structure";
import {
  type Bin,
  histogram,
  type Moved,
  piecesOf,
  type Span,
  sliceAt,
  slicesOf,
  timeMarks,
} from "@/constellation/timeline";
import { useElementSize } from "@/lib/hooks";
import { formatDate } from "@/lib/time";
import { Button, cx, Segmented } from "@/ui/primitives";
import s from "./map.module.css";
import { amount, formatMonth, formatRange, nameOf, plural } from "./words";

export type Playing = "off" | "playing" | "paused" | "ended";

/** The replay's state without its sixty updates a second. */
export function usePlaying(replay: Signal<ReplayStatus | null>): Playing {
  return useSyncExternalStore(replay.subscribe, () => {
    const status = replay.value;
    if (status === null) return "off";
    return status.playing ? "playing" : status.done ? "ended" : "paused";
  });
}

const PLAY_LABEL: Record<Playing, string> = {
  off: "Play history",
  playing: "Pause",
  paused: "Resume",
  ended: "Play again",
};

const SPEEDS = [
  { value: 1, label: "1×" },
  { value: 2, label: "2×" },
  { value: 4, label: "4×" },
];

export function Player({
  stage,
  replay,
  disabled,
  speed,
  onToggle,
  onSpeed,
}: {
  stage: Stage | null;
  replay: Signal<ReplayStatus | null>;
  disabled: boolean;
  speed: number;
  /** play, pause or go on */
  onToggle: () => void;
  onSpeed: (speed: number) => void;
}) {
  const playing = usePlaying(replay);
  return (
    <div className={s.player}>
      <div className={s.playerButtons}>
        <Button
          small
          icon={playing === "playing" ? <Pause /> : <Play />}
          disabled={disabled || !stage}
          onClick={onToggle}
        >
          {PLAY_LABEL[playing]}
        </Button>
        {(playing === "playing" || playing === "paused") && (
          <Button small icon={<Square />} onClick={() => stage?.stopReplay()}>
            Stop
          </Button>
        )}
      </div>
      <Segmented label="Speed" value={speed} options={SPEEDS} onChange={onSpeed} />
    </div>
  );
}

const HEIGHT = 72;
const HORIZON = 36;
const REACH = 33;

export function Timeline({
  session,
  snapshot,
  stage,
  replay,
}: {
  session: Session;
  snapshot: Snapshot;
  stage: Stage | null;
  replay: Signal<ReplayStatus | null>;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(plot);
  const [hover, setHover] = useState<number | null>(null);
  const playing = usePlaying(replay);
  const { span, filter, structure, selection } = snapshot;
  // Beside the details of two stars, it is about what went between them.
  const reference = Scene.reference(snapshot);
  const other = selection?.type === "link" ? selection.b : null;

  if (!span || width === 0) return <div ref={plot} className={s.plot} style={{ height: HEIGHT + 18 }} />;

  // The histogram always shows all of time; the window only marks a part of it.
  const weights = filter.window ? weigh(structure, { window: null, min: filter.min }) : snapshot.weights;
  const slices = slicesOf(span, width);
  const at = (id: string) => structure.indexOf.get(id) ?? -1;
  const pieces = piecesOf(structure, weights, at(reference), other === null ? undefined : at(other));
  const bins = histogram(pieces, slices.edges);
  const scale = width / (span.to - span.from);
  const pointed = hover === null || playing !== "off" ? undefined : bins[Math.min(hover, bins.length - 1)];

  return (
    <div ref={plot} className={s.plot} style={{ height: HEIGHT + 18 }}>
      <Horizon bins={bins} span={span} width={width} window={filter.window} pointed={pointed} />
      <Brush
        width={width}
        span={span}
        edges={slices.edges}
        window={filter.window}
        scrubbing={playing !== "off"}
        onWindow={(window) => session.setFilter({ window })}
        onScrub={(time) => stage?.seek(time)}
        onHover={setHover}
      />
      <Playhead span={span} width={width} replay={replay} />
      {pointed && pointed.count > 0 && (
        <BinNote
          bin={pointed}
          when={slices.months ? formatMonth(pointed.from) : formatRange(pointed.from, pointed.to)}
          x={((pointed.from + pointed.to) / 2 - span.from) * scale}
          width={width}
          name={nameOf(snapshot, reference)}
          other={other && nameOf(snapshot, other)}
        />
      )}
    </div>
  );
}

function Horizon({
  bins,
  span,
  width,
  window,
  pointed,
}: {
  bins: Bin[];
  span: Span;
  width: number;
  window: Span | null;
  /** the one under the pointer */
  pointed: Bin | undefined;
}) {
  // Payments differ by orders of magnitude, so heights follow the square root.
  const most = Math.max(1e-9, ...bins.map((b) => Math.max(b.received, b.sent)));
  const tall = (flux: number) => (flux > 0 ? Math.max(1.5, Math.sqrt(flux / most) * REACH) : 0);
  const scale = width / (span.to - span.from);
  return (
    <svg className={s.horizon} width={width} height={HEIGHT + 18} role="img" aria-label="Activity over time">
      {bins.map((b) => {
        const step = (b.to - b.from) * scale;
        const gap = Math.min(2, step * 0.3);
        const bar = { x: (b.from - span.from) * scale + gap / 2, width: Math.max(1, step - gap) };
        const out = window !== null && (b.to <= window.from || b.from > window.to);
        return (
          <g key={b.from} className={cx(s.bin, out && s.binOut, b === pointed && s.binHover)}>
            {(["received", "sent"] as const).map((way) => {
              const height = tall(b[way]);
              // What is certain lies at the horizon, what is an average on top of it.
              const certain = height * (1 - b.averaged[way] / Math.max(b[way], 1e-9));
              const place = (from: number, to: number) => ({
                ...bar,
                y: way === "received" ? HORIZON - 0.5 - to : HORIZON + 0.5 + from,
                height: to - from,
              });
              const color = way === "received" ? s.barIn : s.barOut;
              return (
                <Fragment key={way}>
                  {certain > 0.05 && <rect className={color} {...place(0, certain)} />}
                  {height - certain > 0.05 && <rect className={cx(color, s.barAverage)} {...place(certain, height)} />}
                </Fragment>
              );
            })}
          </g>
        );
      })}
      <line className={s.horizonLine} x1={0} x2={width} y1={HORIZON} y2={HORIZON} />
      {timeMarks(span, width).map(({ time, x, label, middle }) => (
        <g key={time}>
          <line className={s.tick} x1={x} x2={x} y1={HEIGHT - 3} y2={HEIGHT + 3} />
          {label && (
            <text className={s.tickText} x={middle} y={HEIGHT + 15} textAnchor="middle">
              {label}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

function BinNote({
  bin,
  when,
  x,
  width,
  name,
  other,
}: {
  bin: Bin;
  when: string;
  x: number;
  width: number;
  name: string;
  /** when it is only about what went between the two */
  other: string | null;
}) {
  const about = (what: keyof Moved) => (bin.averaged[what] > bin[what] * 0.01 ? "about " : "");
  const value = (what: "received" | "sent") => `${about(what)}${amount(BigInt(Math.round(bin[what] * 1e8)))}`;
  const count = Math.max(1, Math.round(bin.count));
  return (
    <div className={s.binNote} style={{ left: Math.max(110, Math.min(width - 110, x)) }}>
      <strong>{when}</strong>
      {bin.received > 0 && (
        <span>
          {name} received {value("received")}
          {other && ` from ${other}`}
        </span>
      )}
      {bin.sent > 0 && (
        <span>
          {name} sent {value("sent")}
          {other && ` to ${other}`}
        </span>
      )}
      <span className={s.faint}>
        {about("count")}
        {plural(count, "transfer")}
      </span>
      {bin.averaged.count > 0 && <span className={s.faint}>An average over a longer time</span>}
    </div>
  );
}

/** The line that crosses the horizon while history plays. It moves without rendering React. */
function Playhead({ span, width, replay }: { span: Span; width: number; replay: Signal<ReplayStatus | null> }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = (status: ReplayStatus | null) => {
      const element = line.current;
      if (!element) return;
      element.style.opacity = status ? "1" : "0";
      if (!status) return;
      const x = ((status.time - span.from) / (span.to - span.from)) * width;
      element.style.transform = `translateX(${x.toFixed(1)}px)`;
    };
    show(replay.value);
    return replay.subscribe(show);
  }, [span, width, replay]);
  return <div ref={line} className={s.playhead} style={{ height: HEIGHT, opacity: 0 }} aria-hidden="true" />;
}

/** The first and the last of some neighbouring bars. */
type Bars = [from: number, to: number];

/** Selects a stretch of time by dragging over its bars, or with two keyboard handles. */
function Brush({
  width,
  span,
  edges,
  window,
  scrubbing,
  onWindow,
  onScrub,
  onHover,
}: {
  width: number;
  span: Span;
  /** where the bars begin and end: only whole ones can be selected */
  edges: readonly number[];
  window: Span | null;
  scrubbing: boolean;
  onWindow: (window: Span | null) => void;
  onScrub: (time: number) => void;
  /** the bar under the pointer */
  onHover: (bar: number | null) => void;
}) {
  const drag = useRef<{ mode: "new" | "from" | "to" | "move" | "scrub"; start: number; bars: Bars } | null>(null);
  const length = span.to - span.from;
  const last = edges.length - 2;
  const xOf = (time: number) => ((time - span.from) / length) * width;
  const timeOf = (x: number) => span.from + Math.max(0, Math.min(1, x / width)) * length;
  const barAt = (x: number) => sliceAt(edges, timeOf(x));
  const barsOf = ({ from, to }: Span): Bars => [sliceAt(edges, from), sliceAt(edges, to)];
  const select = (from: number, to: number) => {
    const [a, b] = [Math.max(0, Math.min(from, last)), Math.max(0, Math.min(to, last))];
    // The next bar begins a second after this window ends.
    onWindow({ from: edges[a]!, to: b === last ? span.to : edges[b + 1]! - 1 });
  };
  const place = (event: PointerEvent<HTMLElement>) => event.clientX - event.currentTarget.getBoundingClientRect().left;

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const x = place(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    onHover(null);
    if (scrubbing) {
      drag.current = { mode: "scrub", start: x, bars: [0, last] };
      onScrub(timeOf(x));
      return;
    }
    const near = event.pointerType === "touch" ? 18 : 8;
    let mode: "new" | "from" | "to" | "move" = "new";
    if (window) {
      const a = xOf(window.from);
      const b = xOf(window.to);
      if (Math.abs(x - a) < near) mode = "from";
      else if (Math.abs(x - b) < near) mode = "to";
      else if (x > a && x < b) mode = "move";
    }
    drag.current = { mode, start: x, bars: window ? barsOf(window) : [barAt(x), barAt(x)] };
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const x = place(event);
    const d = drag.current;
    if (!d) {
      onHover(barAt(x));
      return;
    }
    const [from, to] = d.bars;
    if (d.mode === "scrub") onScrub(timeOf(x));
    else if (d.mode === "new") {
      if (Math.abs(x - d.start) >= 4) select(barAt(Math.min(x, d.start)), barAt(Math.max(x, d.start)));
    } else if (d.mode === "move") {
      const by = Math.max(-from, Math.min(last - to, barAt(x) - barAt(d.start)));
      select(from + by, to + by);
    } else if (d.mode === "from") select(Math.min(barAt(x), to), to);
    else select(from, Math.max(barAt(x), from));
  };

  const up = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    // A plain click outside the window clears it.
    if (d?.mode === "new" && window && Math.abs(place(event) - d.start) < 4) onWindow(null);
  };

  const nudge = (end: "from" | "to") => (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    const [from, to] = barsOf(window ?? span);
    if (event.key === "Escape") onWindow(null);
    else if (event.key === "Home" && end === "from") select(0, to);
    else if (event.key === "End" && end === "to") select(from, last);
    else if (by !== undefined && end === "from") select(Math.min(from + by, to), to);
    else if (by !== undefined) select(from, Math.max(to + by, from));
    else return;
    event.preventDefault();
  };

  const a = window ? xOf(window.from) : 0;
  const b = window ? xOf(window.to) : width;
  return (
    <div
      className={cx(s.brush, scrubbing && s.scrub)}
      style={{ height: HEIGHT }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={() => onHover(null)}
    >
      {window && <div className={s.window} style={{ left: a, width: Math.max(1, b - a) }} />}
      {!scrubbing &&
        (["from", "to"] as const).map((end) => (
          <span
            key={end}
            className={cx(s.handle, !window && s.handleIdle)}
            style={{ left: end === "from" ? a : b }}
            role="slider"
            tabIndex={0}
            aria-label={end === "from" ? "Start of the time window" : "End of the time window"}
            aria-valuemin={span.from}
            aria-valuemax={span.to}
            aria-valuenow={Math.round((window ?? span)[end])}
            aria-valuetext={formatDate((window ?? span)[end])}
            onKeyDown={nudge(end)}
          />
        ))}
    </div>
  );
}
