/**
 * Activity along the horizon: what the star in question received stands above the line, what it sent
 * hangs below, everything else on the map is a faint shape behind. Drag to look at a stretch of time;
 * while history plays, drag to move through it.
 */
import { Pause, Play, Square } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReplayStatus } from "@/constellation/replay";
import { Scene } from "@/constellation/scene";
import type { Session, Snapshot } from "@/constellation/session";
import type { Signal } from "@/constellation/signal";
import type { Stage } from "@/constellation/stage";
import { LUMP, type Structure, weigh } from "@/constellation/structure";
import { type Bin, histogram, type Span, timeMarks } from "@/constellation/timeline";
import { useElementSize } from "@/lib/hooks";
import { formatDate } from "@/lib/time";
import { Button, cx, Segmented } from "@/ui/primitives";
import s from "./map.module.css";
import { amount, formatRange, nameOf, plural } from "./words";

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
  onSpeed,
}: {
  stage: Stage | null;
  replay: Signal<ReplayStatus | null>;
  disabled: boolean;
  speed: number;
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
          onClick={() => (playing === "playing" ? stage?.pauseReplay() : stage?.play(speed))}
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
  const { span, filter, structure } = snapshot;
  const reference = Scene.reference(snapshot);

  if (!span) return <div ref={plot} className={s.plot} style={{ height: HEIGHT }} />;

  // The histogram always shows all of time; the window only marks a part of it.
  const { passes, lumps } = filter.window ? weigh(structure, { window: null, min: filter.min }) : snapshot.weights;
  const star = structure.indexOf.get(reference);
  const count = Math.max(24, Math.min(230, Math.floor(width / 6.5)));
  const side = (i: number) => {
    if (!passes[i]) return null;
    const flow = structure.flows[structure.flowOf[i]!]!;
    return flow.to === star ? 1 : flow.from === star ? -1 : 0;
  };
  const bins = histogram(structure.transfers, span, count, side, beginnings(structure, lumps));

  return (
    <div ref={plot} className={s.plot} style={{ height: HEIGHT + 18 }}>
      {width > 0 && (
        <>
          <Horizon bins={bins} span={span} width={width} window={filter.window} hover={hover} />
          <Brush
            width={width}
            span={span}
            step={(span.to - span.from) / count}
            window={filter.window}
            scrubbing={playing !== "off"}
            onWindow={(window) => session.setFilter({ window })}
            onScrub={(time) => stage?.seek(time)}
            onHover={(x) => setHover(x === null ? null : Math.min(count - 1, Math.floor((x / width) * count)))}
          />
          <Playhead span={span} width={width} replay={replay} />
          {hover !== null && playing === "off" && bins[hover]!.count + bins[hover]!.formed > 0 && (
            <BinNote
              bin={bins[hover]!}
              x={((hover + 0.5) / count) * width}
              width={width}
              name={nameOf(snapshot, reference)}
            />
          )}
        </>
      )}
    </div>
  );
}

/** When the ties began that are known only as sums. Their transactions are nowhere else on the timeline. */
const beginnings = ({ strands }: Structure, lumps: Uint8Array): number[] =>
  strands.flatMap(({ tie: { lump } }, i) => (lump && lumps[i] !== LUMP.out ? [lump.first] : []));

function Horizon({
  bins,
  span,
  width,
  window,
  hover,
}: {
  bins: Bin[];
  span: Span;
  width: number;
  window: Span | null;
  hover: number | null;
}) {
  // Payments differ by orders of magnitude, so heights follow the square root.
  const most = Math.max(1e-9, ...bins.map((b) => Math.max(b.received, b.sent, b.other)));
  const tall = (flux: number) => (flux > 0 ? Math.max(1.5, Math.sqrt(flux / most) * REACH) : 0);
  const mostFormed = Math.max(1, ...bins.map((b) => b.formed));
  const step = width / bins.length;
  const bar = Math.max(1, step - Math.min(2, step * 0.3));
  return (
    <svg className={s.horizon} width={width} height={HEIGHT + 18} role="img" aria-label="Activity over time">
      {bins.map((b, i) => {
        const x = i * step + (step - bar) / 2;
        const out = window !== null && (b.to < window.from || b.from > window.to);
        const other = tall(b.other);
        return (
          <g key={b.from} className={cx(s.bin, out && s.binOut, hover === i && s.binHover)}>
            <rect className={s.barOther} x={x} y={HORIZON - other / 2} width={bar} height={other} />
            <rect
              className={s.barIn}
              x={x}
              y={HORIZON - 0.5 - tall(b.received)}
              width={bar}
              height={tall(b.received)}
            />
            <rect className={s.barOut} x={x} y={HORIZON + 0.5} width={bar} height={tall(b.sent)} />
            {b.formed > 0 && (
              <rect
                className={s.formed}
                x={x}
                y={HEIGHT - 5}
                width={bar}
                height={3}
                opacity={0.3 + 0.7 * Math.sqrt(b.formed / mostFormed)}
              />
            )}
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

function BinNote({ bin, x, width, name }: { bin: Bin; x: number; width: number; name: string }) {
  const value = (flux: number) => amount(BigInt(Math.round(flux * 1e8)));
  return (
    <div className={s.binNote} style={{ left: Math.max(110, Math.min(width - 110, x)) }}>
      <strong>{formatRange(bin.from, bin.to)}</strong>
      {bin.received > 0 && (
        <span>
          {name} received {value(bin.received)}
        </span>
      )}
      {bin.sent > 0 && (
        <span>
          {name} sent {value(bin.sent)}
        </span>
      )}
      {bin.other > 0 && <span>{value(bin.other)} between others</span>}
      {bin.count > 0 && <span className={s.faint}>{plural(bin.count, "transfer")}</span>}
      {bin.formed > 0 && (
        <span className={s.faint}>{plural(bin.formed, "relationship")} known as a sum began here</span>
      )}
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

/** Selects a stretch of time by dragging, or with two keyboard handles. */
function Brush({
  width,
  span,
  step,
  window,
  scrubbing,
  onWindow,
  onScrub,
  onHover,
}: {
  width: number;
  span: Span;
  /** what an arrow key moves a handle by, seconds */
  step: number;
  window: Span | null;
  scrubbing: boolean;
  onWindow: (window: Span | null) => void;
  onScrub: (time: number) => void;
  onHover: (x: number | null) => void;
}) {
  const drag = useRef<{ mode: "new" | "from" | "to" | "move" | "scrub"; start: number; window: Span } | null>(null);
  const length = span.to - span.from;
  const xOf = (time: number) => ((time - span.from) / length) * width;
  const timeOf = (x: number) => span.from + Math.max(0, Math.min(1, x / width)) * length;
  const least = Math.max(1, length / 400);
  const place = (event: PointerEvent<HTMLElement>) => event.clientX - event.currentTarget.getBoundingClientRect().left;

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const x = place(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    onHover(null);
    if (scrubbing) {
      drag.current = { mode: "scrub", start: x, window: span };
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
    drag.current = { mode, start: x, window: window ?? { from: timeOf(x), to: timeOf(x) } };
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const x = place(event);
    const d = drag.current;
    if (!d) {
      onHover(x);
      return;
    }
    if (d.mode === "scrub") onScrub(timeOf(x));
    else if (d.mode === "new") {
      if (Math.abs(x - d.start) < 4) return;
      const [from, to] = [timeOf(Math.min(x, d.start)), timeOf(Math.max(x, d.start))];
      onWindow({ from, to: Math.max(to, from + least) });
    } else if (d.mode === "move") {
      const wide = d.window.to - d.window.from;
      const shift = ((x - d.start) / width) * length;
      const from = Math.max(span.from, Math.min(span.to - wide, d.window.from + shift));
      onWindow({ from, to: from + wide });
    } else if (d.mode === "from") onWindow({ from: Math.min(timeOf(x), d.window.to - least), to: d.window.to });
    else onWindow({ from: d.window.from, to: Math.max(timeOf(x), d.window.from + least) });
  };

  const up = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    // A plain click outside the window clears it.
    if (d?.mode === "new" && window && Math.abs(place(event) - d.start) < 4) onWindow(null);
  };

  const nudge = (end: "from" | "to") => (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }[event.key];
    if (event.key === "Escape") onWindow(null);
    else if (event.key === "Home" && end === "from") onWindow({ from: span.from, to: (window ?? span).to });
    else if (event.key === "End" && end === "to") onWindow({ from: (window ?? span).from, to: span.to });
    else if (by !== undefined) {
      const now = window ?? span;
      onWindow(
        end === "from"
          ? { from: Math.max(span.from, Math.min(now.to - least, now.from + by)), to: now.to }
          : { from: now.from, to: Math.min(span.to, Math.max(now.from + least, now.to + by)) },
      );
    } else return;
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
