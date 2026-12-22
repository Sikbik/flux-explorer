/** The full map: the sky edge to edge, with its instruments laid directly on it. */
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { download, mapImage } from "@/constellation/image";
import { shortAddress } from "@/constellation/look";
import type { ReplayStatus } from "@/constellation/replay";
import { Scene } from "@/constellation/scene";
import type { Session } from "@/constellation/session";
import { Signal } from "@/constellation/signal";
import type { Stage } from "@/constellation/stage";
import { useElementSize, useMediaQuery } from "@/lib/hooks";
import { addressLabel } from "@/lib/labels";
import { formatDate, unixToDay } from "@/lib/time";
import { Button, CopyButton, cx, isUnsupported } from "@/ui/primitives";
import { Filters, Finder, Key, Provenance, ZoomScale } from "./Controls";
import { Inspector } from "./Inspector";
import { MapCanvas } from "./MapCanvas";
import { Notice, Progress, ReplayDate, Totals } from "./Messages";
import s from "./map.module.css";
import { PaymentsTable } from "./PaymentsTable";
import { Player, Timeline, usePlaying } from "./Timeline";
import { useSession } from "./useSession";
import { amount, coverageLine, formatRange, nameOf, plural } from "./words";

export function MapPage({ address }: { address: string }) {
  const session = useSession(address);
  return <div className={s.page}>{session && <OpenMap key={sessionKey(session)} session={session} />}</div>;
}

// A new map starts with fresh instruments.
const keys = new WeakMap<Session, number>();
let nextKey = 0;
function sessionKey(session: Session): number {
  let key = keys.get(session);
  if (key === undefined) {
    key = nextKey++;
    keys.set(session, key);
  }
  return key;
}

function OpenMap({ session }: { session: Session }) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const navigate = useNavigate();
  const [stage, setStage] = useState<Stage | null>(null);
  const [view, setView] = useState<"map" | "table">("map");
  const [undrawable, setUndrawable] = useState(false);
  const [keyOpen, setKeyOpen] = useState(() => window.innerWidth >= 1100 && window.innerHeight >= 700);
  const [speed, setSpeed] = useState(1);
  const [saving, setSaving] = useState<"idle" | "busy" | "failed">("idle");
  const [replay] = useState(() => new Signal<ReplayStatus | null>(null));
  const playing = usePlaying(replay);
  const map = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  /** a star to travel to, once the map has made room for its details */
  const destination = useRef<string | null>(null);
  const topSize = useElementSize(top);
  const bottomSize = useElementSize(bottom);
  const sideSize = useElementSize(side);
  const noticeSize = useElementSize(notice);
  // The same limits as in map.module.css.
  const narrow = useMediaQuery("(max-width: 820px) and (min-height: 521px)");
  const roomy = useMediaQuery("(min-width: 1700px)");
  const dateBeside = useMediaQuery("(min-width: 1440px) and (min-height: 521px)");

  const { focus, weights, whole, selection, expansions, span, filter } = snapshot;
  const label = addressLabel(focus);
  const centre = expansions.get(focus);
  const mapped = whole.totals.transfers > 0;
  /** nothing to draw and nothing to filter: the message says why, and the instruments stay away */
  const barren = !mapped && (centre?.state === "error" || centre?.coverage?.read === 0);
  const inspecting = selection !== null && view === "map" && playing === "off";
  const keyShown = view === "map" && playing === "off" && mapped && !(narrow && inspecting);
  // The key folds away beside the inspector unless there is room for both.
  const keyFull = keyOpen && (!inspecting || roomy);
  const insets = {
    top: playing !== "off" && dateBeside ? 132 : narrow ? topSize.height + 12 : 58,
    left: narrow ? 14 : keyShown && keyFull ? 118 : 44,
    right: inspecting && !narrow ? 400 : narrow ? 14 : 44,
    bottom:
      (inspecting && narrow ? sideSize.height : bottomSize.height) +
      20 +
      (noticeSize.height > 0 ? noticeSize.height + 24 : 0),
  };

  const goTo = (id: string) => {
    session.pull(id);
    if (!session.getSnapshot().structure.indexOf.has(id)) return;
    setView("map");
    destination.current = id;
    session.select({ type: "star", id });
  };
  const makeCentre = (id: string) => {
    session.recentre(id);
    void navigate({ to: "/constellation/$address", params: { address: id }, viewTransition: false });
  };
  const start = (id: string) =>
    void navigate({ to: "/constellation/$address", params: { address: id }, viewTransition: false });
  const togglePlay = () => {
    if (!stage || !span) return;
    if (playing === "playing") stage.pauseReplay();
    else stage.play(speed);
  };
  const toggleView = () => {
    if (view === "map") stage?.stopReplay();
    setView(view === "map" ? "table" : "map");
  };
  const save = (stage: Stage) => {
    const name = nameOf(snapshot, Scene.reference(snapshot));
    const file = `constellation-${shortAddress(focus).replace("…", "-")}-${unixToDay(Date.now() / 1000)}.png`;
    setSaving("busy");
    mapImage(stage, {
      title: label ?? focus,
      facts: [
        plural(weights.totals.relationships, "relationship"),
        plural(weights.totals.transfers, "transfer"),
        amount(weights.totals.value),
        ...(span ? [formatRange((filter.window ?? span).from, (filter.window ?? span).to)] : []),
      ],
      received: `Received by ${name}`,
      sent: `Sent by ${name}`,
      notes: [
        `${coverageLine(snapshot)}, saved on ${formatDate(Date.now() / 1000)}.`,
        "Amounts shared by several addresses in one transaction are split evenly, which is an estimate.",
      ],
    }).then(
      (blob) => {
        download(blob, file);
        setSaving("idle");
      },
      () => setSaving("failed"),
    );
  };

  // Selecting something hidden under a panel brings it into view.
  const reveal = useEffectEvent(() => {
    if (selection?.type !== "star") return;
    if (destination.current === selection.id) stage?.goTo(selection.id);
    else stage?.nudge(selection.id);
    destination.current = null;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the selection or the panel changes.
  useEffect(reveal, [selection, inspecting, sideSize.height]);

  // Labels keep clear of everything that has text of its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the layout changes.
  useEffect(() => {
    const origin = map.current?.getBoundingClientRect();
    if (!stage || !origin) return;
    const areas = [...map.current!.querySelectorAll("[data-solid]")].map((area) => area.getBoundingClientRect());
    stage.setTaken(
      areas
        .filter(({ width, height }) => width * height > 0)
        .map(({ left, top, right, bottom }) => ({
          x0: left - origin.left,
          y0: top - origin.top,
          x1: right - origin.left,
          y1: bottom - origin.top,
        })),
    );
  }, [stage, keyShown, keyFull, inspecting, playing, topSize, bottomSize, sideSize, noticeSize]);

  return (
    <div ref={map} className={cx(s.map, playing !== "off" && s.isPlaying)}>
      {!undrawable && (
        <MapCanvas
          session={session}
          snapshot={snapshot}
          insets={insets}
          follow={!(narrow && inspecting)}
          hidden={view === "table"}
          replay={replay}
          onStage={setStage}
          onCentre={makeCentre}
          onOpenAddress={(id) => void navigate({ to: "/address/$address", params: { address: id } })}
          onTogglePlay={togglePlay}
          onFailed={() => {
            setUndrawable(true);
            setView("table");
          }}
        />
      )}
      <div className={s.scrims} aria-hidden="true">
        <span className={s.scrimTop} />
        <span className={s.scrimBottom} style={{ height: bottomSize.height + 64 }} />
        {inspecting && !narrow && <span className={s.scrimSide} />}
      </div>

      {view === "table" && mapped && <PaymentsTable session={session} snapshot={snapshot} onGoTo={goTo} />}

      <header className={s.top} ref={top}>
        <div className={s.heading} data-solid>
          <p className={s.caption}>Constellation</p>
          <h1 className={cx(s.title, !label && s.titleAddress)}>
            <span className="sr-only">Constellation of </span>
            {label ?? shortAddress(focus)}
            <CopyButton value={focus} label="Copy address" />
          </h1>
          <Totals snapshot={snapshot} />
          {!isUnsupported(centre?.error) && <Finder snapshot={snapshot} onGoTo={goTo} onStart={start} />}
        </div>
        <div className={s.tools} data-solid>
          {!barren && (
            <>
              {view === "map" && (
                <Button small onClick={() => stage?.fit()}>
                  Fit
                </Button>
              )}
              {!undrawable && (
                <Button small onClick={toggleView}>
                  {view === "map" ? "Table" : "Map"}
                </Button>
              )}
              {view === "map" && (
                <Button small disabled={!stage || saving === "busy"} onClick={() => stage && save(stage)}>
                  {saving === "busy" ? "Saving" : saving === "failed" ? "Not saved" : narrow ? "Save" : "Save image"}
                </Button>
              )}
              <Button small onClick={() => session.reset()}>
                {narrow ? "Reset" : "Start over"}
              </Button>
            </>
          )}
        </div>
      </header>

      {playing !== "off" && <ReplayDate replay={replay} span={filter.window ?? span} />}

      {stage && view === "map" && !narrow && !barren && <ZoomScale stage={stage} />}

      {keyShown && (
        <div className={s.keyWrap} data-solid style={{ bottom: bottomSize.height + 10 }}>
          <button type="button" className={s.keyToggle} aria-expanded={keyFull} onClick={() => setKeyOpen(!keyFull)}>
            Key
          </button>
          {keyFull && <Key snapshot={snapshot} />}
        </div>
      )}

      <div ref={notice} className={s.notice} data-solid style={{ bottom: bottomSize.height + (narrow ? 28 : 40) }}>
        {(view === "map" || !mapped) && playing === "off" && !(narrow && inspecting) && (
          <Notice snapshot={snapshot} session={session} />
        )}
      </div>

      <div ref={side} className={s.side}>
        {inspecting && <Inspector session={session} snapshot={snapshot} onCentre={makeCentre} onGoTo={goTo} />}
      </div>

      <footer ref={bottom} className={cx(s.bottom, inspecting && narrow && s.bottomHidden)} data-solid>
        {!barren && (
          <>
            <div className={s.deck}>
              <Player
                stage={stage}
                replay={replay}
                disabled={!span || view === "table"}
                speed={speed}
                onSpeed={(value) => {
                  setSpeed(value);
                  stage?.setSpeed(value);
                }}
              />
              <div className={s.time}>
                <Timeline session={session} snapshot={snapshot} stage={stage} replay={replay} />
              </div>
              <Filters session={session} snapshot={snapshot} />
            </div>
            <div className={s.colophon}>
              <Provenance snapshot={snapshot} />
              {filter.window && playing === "off" && (
                <span className={s.windowNote}>
                  {formatRange(filter.window.from, filter.window.to)}{" "}
                  <button type="button" className={s.inline} onClick={() => session.setFilter({ window: null })}>
                    Show all time
                  </button>
                </span>
              )}
              <Progress session={session} snapshot={snapshot} />
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
