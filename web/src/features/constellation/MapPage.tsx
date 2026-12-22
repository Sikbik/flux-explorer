/** The full map: the sky edge to edge, with its instruments laid directly on it. */

import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { useBlockEvents } from "@/app/live";
import { download, mapImage } from "@/constellation/image";
import { shortAddress } from "@/constellation/look";
import type { ReplayStatus } from "@/constellation/replay";
import { Scene } from "@/constellation/scene";
import type { Session } from "@/constellation/session";
import { Signal } from "@/constellation/signal";
import type { Stage } from "@/constellation/stage";
import { useDocumentVisible, useElementSize, useMediaQuery } from "@/lib/hooks";
import { addressLabel } from "@/lib/labels";
import { formatDate, unixToDay } from "@/lib/time";
import { Button, CopyButton, cx, isUnsupported } from "@/ui/primitives";
import { Filters, Finder, Key, Provenance, ZoomScale } from "./Controls";
import { Inspector } from "./Inspector";
import { MapCanvas } from "./MapCanvas";
import { Notice, Progress, QuestLine, ReplayDate, Totals } from "./Messages";
import s from "./map.module.css";
import { PaymentsTable } from "./PaymentsTable";
import { ReachControl } from "./ReachControl";
import { parseMapSearch } from "./search";
import { Player, Timeline, usePlaying } from "./Timeline";
import { useMapInAddress, useSession } from "./useSession";
import { amount, coverageLine, formatRange, nameOf, newsLine, plural } from "./words";

/** Milliseconds the replay waits for the months in which the money moved. It can also do without. */
const PATIENCE = 2500;
/** And after a new block until the data source has surely added it to the histories. */
const SOON = 1200;
const pause = (time: number) => new Promise<void>((resolve) => setTimeout(resolve, time));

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
  /** null until somebody opens or closes it: then it is open where there is room */
  const [keyChoice, setKeyChoice] = useState<boolean | null>(null);
  const [speed, setSpeed] = useState(1);
  const [saving, setSaving] = useState<"idle" | "busy" | "failed">("idle");
  /** on a narrow screen there is only room for the finder while somebody needs it */
  const [finding, setFinding] = useState(false);
  const [replay] = useState(() => new Signal<ReplayStatus | null>(null));
  const playing = usePlaying(replay);
  const map = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  /** a star to show with its trail, wherever the view is, once the map has made room for its details */
  const wanted = useRef<string | null>(null);
  const topSize = useElementSize(top);
  const bottomSize = useElementSize(bottom);
  const sideSize = useElementSize(side);
  const noticeSize = useElementSize(notice);
  // The same limits as in map.module.css.
  const narrow = useMediaQuery("(max-width: 820px) and (min-height: 521px)");
  const roomy = useMediaQuery("(min-width: 1700px)");
  const roomForKey = useMediaQuery("(min-width: 1180px) and (min-height: 740px)");
  const margin = useMediaQuery("(min-width: 1180px)");
  const low = useMediaQuery("(max-height: 520px)");
  const dateBeside = useMediaQuery("(min-width: 1440px) and (min-height: 521px)");

  useMapInAddress(session, snapshot);

  // A block that comes while history plays is caught up with by the next one.
  const visible = useDocumentVisible();
  useBlockEvents(() => {
    if (visible && playing === "off") setTimeout(() => void session.follow(), SOON);
  });

  const { focus, weights, whole, selection, expansions, span, filter, trace, walk } = snapshot;
  const label = addressLabel(focus);
  const centre = expansions.get(focus);
  const mapped = whole.totals.relationships > 0;
  /** nothing to draw and nothing to filter: the message says why, and the instruments stay away */
  const barren = !mapped && centre !== undefined && centre.state !== "loading" && trace.way === "both";
  const inspecting = selection !== null && view === "map" && playing === "off";
  /** the details take the lower half of a narrow screen, and the map stays where it is */
  const halved = narrow && inspecting;
  const keyShown = view === "map" && playing === "off" && mapped && !halved;
  // The key folds away beside the inspector unless there is room for both.
  const keyFull = (keyChoice ?? roomForKey) && (!inspecting || roomy);
  const insets = {
    top: playing !== "off" && dateBeside ? 132 : narrow ? topSize.height + 12 : 58,
    left: narrow ? 14 : keyShown && keyFull ? 118 : 44,
    right: inspecting && !narrow ? 400 : narrow ? 14 : 44,
    bottom: (halved ? sideSize.height : bottomSize.height) + 20 + (noticeSize.height > 0 ? noticeSize.height + 24 : 0),
  };

  const goTo = (id: string) => {
    session.pull(id);
    if (!session.getSnapshot().structure.indexOf.has(id)) return;
    setView("map");
    wanted.current = id;
    session.select({ type: "star", id });
  };
  const connect = (id: string) => {
    setView("map");
    wanted.current = id;
    void session.seek(id);
  };
  // How far and which way stays as it is, wherever the map goes.
  const start = (address: string) =>
    void navigate({
      to: "/constellation/$address",
      params: { address },
      search: (now: Record<string, unknown>) => ({ ...parseMapSearch(now), star: undefined }),
      viewTransition: false,
    });
  const makeCentre = (id: string) => {
    session.recentre(id);
    start(id);
  };
  const togglePlay = async () => {
    if (!stage || !span) return;
    if (playing === "playing") {
      stage.pauseReplay();
      return;
    }
    if (playing === "off") {
      await Promise.race([session.byMonth(), pause(PATIENCE)]);
      stage.show(session.getSnapshot());
    }
    stage.play(speed);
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
        ...(trace.hops > 1 ? [plural(trace.hops, "hop")] : []),
        plural(weights.totals.relationships, "relationship"),
        plural(weights.totals.transfers, "transfer"),
        amount(weights.totals.value),
        ...(span ? [formatRange((filter.window ?? span).from, (filter.window ?? span).to)] : []),
      ],
      received: `Received by ${name}`,
      sent: `Sent by ${name}`,
      notes: [
        `${coverageLine(snapshot)}, saved on ${formatDate(Date.now() / 1000)}.`,
        "Where several addresses share a transaction its amount is split between them, which is an estimate.",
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
    stage?.nudge(selection.id, wanted.current === selection.id || undefined);
    wanted.current = null;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the selection or the panel changes.
  useEffect(reveal, [selection, inspecting, sideSize.height, topSize.height]);

  // Labels keep clear of everything that has text of its own, and so do stars if there is room.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again whenever the layout changes.
  useEffect(() => {
    const origin = map.current?.getBoundingClientRect();
    if (!stage || !origin) return;
    const solid = map.current!.querySelectorAll("[data-solid], [data-solid-parts] > *");
    const areas = [...solid].map((area) => area.getBoundingClientRect());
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
  }, [stage, keyShown, keyFull, inspecting, playing, walk.state, topSize, bottomSize, sideSize, noticeSize]);

  return (
    <div ref={map} className={cx(s.map, playing !== "off" && s.isPlaying)}>
      {!undrawable && (
        <MapCanvas
          session={session}
          snapshot={snapshot}
          insets={insets}
          follow={!halved}
          hidden={view === "table"}
          replay={replay}
          onStage={setStage}
          onCentre={makeCentre}
          onOpenAddress={(id) => void navigate({ to: "/address/$address", params: { address: id } })}
          onTogglePlay={() => void togglePlay()}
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
        <div className={cx(s.heading, view === "table" && s.headingWide)} data-solid-parts>
          <p className={s.caption}>Constellation</p>
          <h1 className={cx(s.title, !label && s.titleAddress)}>
            <span className="sr-only">Constellation of </span>
            {label ?? shortAddress(focus)}
            <CopyButton value={focus} label="Copy address" />
          </h1>
          {narrow && !isUnsupported(centre?.error) && (
            <button
              type="button"
              className={s.findToggle}
              aria-label="Find an address"
              aria-expanded={finding}
              onClick={() => setFinding(!finding)}
            >
              <Search size={17} />
            </button>
          )}
          <Totals snapshot={snapshot} />
          {!isUnsupported(centre?.error) && (!narrow || finding) && (
            <Finder
              snapshot={snapshot}
              focused={finding}
              onGoTo={goTo}
              onConnect={session.source.capabilities?.graph ? connect : null}
              onStart={start}
              onClose={() => setFinding(false)}
            />
          )}
          <QuestLine session={session} snapshot={snapshot} onStart={start} />
          {!barren && !narrow && <ReachControl session={session} snapshot={snapshot} brief={low} />}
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
        {/* Half a screen is little for a trail, so the scale makes way for it while there is nothing to do there. */}
        {!barren && narrow && !(halved && walk.state === "resting" && walk.failed === 0) && (
          <div className={s.reachRow} data-solid>
            <ReachControl session={session} snapshot={snapshot} brief />
          </div>
        )}
      </header>

      {playing !== "off" && <ReplayDate replay={replay} span={filter.window ?? span} />}

      {/* Without a margin for it the scale makes way for the key. */}
      {stage && view === "map" && !narrow && !barren && (margin || !(keyShown && keyFull)) && (
        <ZoomScale stage={stage} />
      )}

      {keyShown && (
        <div className={s.keyWrap} data-solid style={{ bottom: bottomSize.height + 10 }}>
          <button type="button" className={s.keyToggle} aria-expanded={keyFull} onClick={() => setKeyChoice(!keyFull)}>
            Key
          </button>
          {keyFull && <Key snapshot={snapshot} />}
        </div>
      )}

      <div ref={notice} className={s.notice} data-solid style={{ bottom: bottomSize.height + (narrow ? 28 : 40) }}>
        {(view === "map" || !mapped) && playing === "off" && !halved && (
          <Notice snapshot={snapshot} session={session} />
        )}
      </div>

      <div ref={side} className={s.side}>
        {inspecting && <Inspector session={session} snapshot={snapshot} onCentre={makeCentre} onGoTo={goTo} />}
      </div>

      <footer ref={bottom} className={cx(s.bottom, halved && s.bottomHidden)} data-solid>
        {!barren && (
          <>
            <div className={s.deck}>
              <Player
                stage={stage}
                replay={replay}
                disabled={!span || view === "table"}
                speed={speed}
                onToggle={() => void togglePlay()}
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
              <Provenance session={session} snapshot={snapshot} brief={narrow} />
              {filter.window && playing === "off" && (
                <span className={s.windowNote}>
                  {formatRange(filter.window.from, filter.window.to)}{" "}
                  <button type="button" className={s.inline} onClick={() => session.setFilter({ window: null })}>
                    Show all time
                  </button>
                  {weights.totals.open > 0 && (
                    <span className={s.faint}>
                      {" "}
                      {plural(weights.totals.open, "relationship")} may have more here, on dates that were not read
                    </span>
                  )}
                </span>
              )}
              <Progress session={session} snapshot={snapshot} />
              {/* On the map a comet with the amount says it. */}
              <span className="sr-only" role="status">
                {newsLine(snapshot)}
              </span>
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
