/** Hosts the drawing engine: feeds it the map, and turns pointer and keys into selections. */
import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { Insets } from "@/constellation/camera";
import type { ReplayStatus } from "@/constellation/replay";
import { same, type Target } from "@/constellation/scene";
import type { Session, Snapshot } from "@/constellation/session";
import type { Signal } from "@/constellation/signal";
import { Stage } from "@/constellation/stage";
import { transfersOf } from "@/constellation/structure";
import { useDocumentVisible, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { cx } from "@/ui/primitives";
import s from "./map.module.css";
import { amount, describeStar, nameOf, plural } from "./words";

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
        onHover: (target, at) => setHover(target ? { target, x: at.x, y: at.y } : null),
        onSelect: (target) => session.select(target),
        onOpen: (id) => {
          const star = session.getSnapshot().structure.stars[session.getSnapshot().structure.indexOf.get(id) ?? -1];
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
    const star = selected ? snapshot.structure.stars[snapshot.structure.indexOf.get(selected) ?? -1] : undefined;
    if (arrow) {
      const next = selected ? stage.neighbour(selected, ...arrow) : snapshot.focus;
      if (next) {
        session.select({ type: "star", id: next });
        stage.nudge(next);
      }
    } else if (event.key === "Enter" && star) {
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
        Arrow keys move between stars. Enter expands a star, C makes it the centre, O opens its address page, plus and
        minus zoom, 0 fits the map, space plays its history. The table lists the same payments.
      </p>
      <p className="sr-only" aria-live="polite">
        {selected ? [nameOf(snapshot, selected), ...describeStar(snapshot, selected)].join(". ") : ""}
      </p>
      {hover && !hidden && !same(hover.target, snapshot.selection) && (
        <Tooltip hover={hover} snapshot={snapshot} width={stage?.camera.width ?? 0} />
      )}
    </>
  );
}

function Tooltip({ hover, snapshot, width }: { hover: Hover; snapshot: Snapshot; width: number }) {
  const { target, x, y } = hover;
  let title: ReactNode;
  let lines: string[];
  if (target.type === "star") {
    title = nameOf(snapshot, target.id);
    lines = describeStar(snapshot, target.id);
  } else {
    const between = transfersOf(snapshot.structure, snapshot.weights.passes, target.a, target.b);
    if (between.length === 0) return null;
    const { indexOf, stars, foldOf } = snapshot.structure;
    if (!indexOf.has(target.a) || !indexOf.has(target.b)) return null;
    const a = stars[indexOf.get(target.a)!]!;
    const paid = between.filter((t) => (foldOf.get(t.from) ?? t.from) === a.id).reduce((sum, t) => sum + t.value, 0n);
    const back = between.reduce((sum, t) => sum + t.value, 0n) - paid;
    const nameA = nameOf(snapshot, target.a);
    const nameB = nameOf(snapshot, target.b);
    title = `${nameA} and ${nameB}`;
    lines = [
      ...(paid > 0n ? [`${nameA} paid ${amount(paid)}`] : []),
      ...(back > 0n ? [`${nameB} paid ${amount(back)}`] : []),
      `In ${plural(between.length, "transfer")}`,
    ];
  }
  const flip = x > width - 280;
  return (
    <div className={s.tooltip} style={{ left: x, top: y, translate: flip ? "calc(-100% - 16px) 14px" : "16px 14px" }}>
      <strong>{title}</strong>
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </div>
  );
}
