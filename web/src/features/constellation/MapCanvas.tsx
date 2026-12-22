/** Hosts the drawing engine: feeds it the map, and turns pointer and keys into selections. */
import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { Insets } from "@/constellation/camera";
import type { ReplayStatus } from "@/constellation/replay";
import { same, type Target } from "@/constellation/scene";
import type { Session, Snapshot } from "@/constellation/session";
import type { Signal } from "@/constellation/signal";
import { Stage } from "@/constellation/stage";
import { dealingWith } from "@/constellation/structure";
import { useDocumentVisible, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { cx } from "@/ui/primitives";
import s from "./map.module.css";
import { amount, describeStar, formatRange, mark, nameOf, plural, starOf, trailLine } from "./words";

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

interface Hover {
  target: Target;
  x: number;
  y: number;
  /** it is above the centre, so its trail runs down from it */
  above: boolean;
}

export function MapCanvas({
  session,
  snapshot,
  insets,
  follow,
  hidden,
  replay,
  onStage,
  onCentre,
  onOpenAddress,
  onTogglePlay,
  onFailed,
}: {
  session: Session;
  snapshot: Snapshot;
  insets: Insets;
  /** refit the map when the insets change */
  follow: boolean;
  /** something else is shown in its place */
  hidden: boolean;
  replay: Signal<ReplayStatus | null>;
  onStage: (stage: Stage | null) => void;
  onCentre: (id: string) => void;
  onOpenAddress: (id: string) => void;
  onTogglePlay: () => void;
  /** the browser cannot draw the map */
  onFailed: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const reduced = useReducedMotion();
  const onScreen = useOnScreen(host, "0px");
  const visible = useDocumentVisible();
  const help = useId();

  const failed = useEffectEvent(onFailed);
  const announceStage = useEffectEvent(onStage);
  const initial = useRef({ reduced, insets });

  useEffect(() => {
    if (!host.current) return;
    let created: Stage;
    try {
      created = new Stage(host.current, {
        still: initial.current.reduced,
        insets: initial.current.insets,
        labels: window.innerWidth < 720 ? 26 : 64,
        frame: true,
        onHover: (target, { x, y }) => {
          const { focus } = created.scene;
          const above = focus !== undefined && y < created.camera.toScreen(focus).y;
          setHover(target ? { target, x, y, above } : null);
        },
        onSelect: (target) => session.select(target),
        onOpen: (id) => {
          const star = starOf(session.getSnapshot(), id);
          if (star?.kind === "fold") session.unfold(id);
          else if (star?.kind === "address") void session.open(id);
        },
        onReplay: (status) => replay.emit(status),
      });
    } catch (error) {
      console.warn("constellation cannot be drawn", error);
      failed();
      return;
    }
    created.show(session.getSnapshot());
    setStage(created);
    announceStage(created);
    return () => {
      created.dispose();
      replay.emit(null);
      setStage(null);
      announceStage(null);
    };
  }, [session, replay]);

  useEffect(() => {
    stage?.show(snapshot);
  }, [stage, snapshot]);

  useEffect(() => {
    stage?.setInsets(insets, follow);
  }, [stage, insets, follow]);

  useEffect(() => {
    stage?.setStill(reduced);
  }, [stage, reduced]);

  useEffect(() => {
    stage?.setPaused(!onScreen || !visible || hidden);
  }, [stage, onScreen, visible, hidden]);

  const selected = snapshot.selection?.type === "star" ? snapshot.selection.id : null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!stage || event.metaKey || event.ctrlKey || event.altKey) return;
    const arrow = ARROWS[event.key];
    const star = selected ? starOf(snapshot, selected) : undefined;
    const move = (id: string | null) => {
      if (!id) return;
      session.select({ type: "star", id });
      stage.nudge(id);
    };
    if (arrow) move(selected ? stage.neighbour(selected, ...arrow) : snapshot.focus);
    else if (event.key === "t") move(star?.home ?? null);
    else if (/^[1-4]$/.test(event.key)) session.setTrace({ hops: Number(event.key) });
    else if (event.key === "Enter" && star) {
      if (star.kind === "fold") session.unfold(star.id);
      else if (star.kind === "address") void session.open(star.id);
    } else if (event.key === "c" && star?.kind === "address") onCentre(star.id);
    else if (event.key === "o" && star?.kind === "address") onOpenAddress(star.id);
    else if (event.key === "+" || event.key === "=") stage.zoomBy(1.35);
    else if (event.key === "-") stage.zoomBy(1 / 1.35);
    else if (event.key === "0") stage.fit();
    else if (event.key === " ") onTogglePlay();
    else if (event.key === "Escape" && snapshot.selection) session.select(null);
    else return;
    event.preventDefault();
  };

  return (
    <>
      <div
        ref={host}
        className={cx(s.canvas, hidden && s.canvasHidden)}
        role="application"
        tabIndex={hidden ? -1 : 0}
        aria-hidden={hidden}
        aria-label={`Map of ${plural(snapshot.structure.stars.length, "star")} around ${nameOf(snapshot, snapshot.focus)}`}
        aria-describedby={help}
        onKeyDown={onKeyDown}
      />
      <p id={help} className="sr-only">
        Arrow keys move between stars, T moves along the trail towards the centre. Enter expands a star, C makes it the
        centre, O opens its address page. 1 to 4 set how many hops to follow, plus and minus zoom, 0 fits the map, space
        plays its history. The table lists the same payments.
      </p>
      <p className="sr-only" aria-live="polite">
        {selected
          ? [nameOf(snapshot, selected), ...describeStar(snapshot, selected), trailLine(snapshot, selected)]
              .filter(Boolean)
              .join(". ")
          : ""}
      </p>
      {hover && !hidden && !same(hover.target, snapshot.selection) && (
        <Tooltip hover={hover} snapshot={snapshot} width={stage?.camera.width ?? 0} />
      )}
    </>
  );
}

function Tooltip({ hover, snapshot, width }: { hover: Hover; snapshot: Snapshot; width: number }) {
  const { target, x, y, above } = hover;
  let title: ReactNode;
  let lines: string[];
  if (target.type === "star") {
    title = nameOf(snapshot, target.id);
    lines = describeStar(snapshot, target.id);
  } else {
    const { a, b } = target;
    const { indexOf } = snapshot.structure;
    if (!indexOf.has(a) || !indexOf.has(b)) return null;
    const dealing = dealingWith(snapshot.structure, snapshot.weights, a, b);
    if (dealing.count === 0 && !dealing.open) return null;
    const nameA = nameOf(snapshot, a);
    const nameB = nameOf(snapshot, b);
    title = `${nameA} and ${nameB}`;
    lines = [
      ...(dealing.sent > 0n ? [`${nameA} paid ${mark(dealing)}${amount(dealing.sent)}`] : []),
      ...(dealing.received > 0n ? [`${nameB} paid ${mark(dealing)}${amount(dealing.received)}`] : []),
      dealing.count > 0
        ? `In ${plural(dealing.count, "transfer")}, ${formatRange(dealing.first, dealing.last)}`
        : "May have dealt in this time window",
    ];
  }
  // It opens away from the centre, so it does not cover the trail that leads there.
  const aside = x > width - 280 ? "calc(-100% - 16px)" : "16px";
  const down = above && y > 130 ? "calc(-100% - 14px)" : "14px";
  return (
    <div className={s.tooltip} style={{ left: x, top: y, translate: `${aside} ${down}` }}>
      <strong>{title}</strong>
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </div>
  );
}
