/** How far the map goes and which way it follows the money: the orbits laid out as a scale, and the walk along it. */
import { type CSSProperties, useId } from "react";
import { formatCount } from "@/chain/units";
import { MOST_HOPS, type Way } from "@/constellation/reach";
import type { Session, Snapshot } from "@/constellation/session";
import { cx, Segmented } from "@/ui/primitives";
import s from "./map.module.css";
import { plural, walkLine } from "./words";

const HOPS = Array.from({ length: MOST_HOPS }, (_, i) => i + 1);

/** In the order of the map: money comes from the left and goes to the right. */
const WAYS: { value: Way; label: string }[] = [
  { value: "sources", label: "Sources" },
  { value: "both", label: "Both" },
  { value: "destinations", label: "Destinations" },
];

export function ReachControl({
  session,
  snapshot,
  brief = false,
}: {
  session: Session;
  snapshot: Snapshot;
  /** say something only while there is something to do */
  brief?: boolean;
}) {
  const { trace, walk, structure } = snapshot;
  const group = useId();
  const found = HOPS.map((hop) => structure.stars.filter((star) => star.hop === hop && star.kind === "address").length);
  // Until the walk has been there, a hop is only wanted.
  const reached = walk.state === "resting" ? trace.hops : Math.max(1, walk.hop - 1);
  return (
    <div className={s.reach} data-solid-parts>
      <fieldset className={s.hops}>
        <legend className="sr-only">How many hops to follow the money</legend>
        <span className={s.hopCentre} aria-hidden="true" />
        {HOPS.map((hop) => {
          const count = hop <= trace.hops ? found[hop - 1]! : 0;
          const share = walk.state === "walking" && hop === walk.hop ? walk.done / Math.max(1, walk.of) : null;
          return (
            <label
              key={hop}
              className={cx(
                s.hop,
                hop <= reached ? s.hopOn : hop <= trace.hops && s.hopDue,
                share !== null && s.hopFilling,
              )}
              style={share === null ? undefined : ({ "--done": share } as CSSProperties)}
              title={`Follow the money ${plural(hop, "hop")} from the centre`}
            >
              <input
                type="radio"
                name={group}
                value={hop}
                checked={hop === trace.hops}
                aria-label={`${plural(hop, "hop")}${count > 0 ? `, ${plural(count, "address", "addresses")}` : ""}`}
                onChange={() => session.setTrace({ hops: hop })}
              />
              <span className={s.hopCount} aria-hidden="true">
                {count > 0 && formatCount(count)}
              </span>
              <span className={s.hopMark} aria-hidden="true" />
              <span className={s.hopName} aria-hidden="true">
                {hop}
                {hop === 1 && <span> hop</span>}
              </span>
            </label>
          );
        })}
      </fieldset>
      <Segmented
        label="Which way to follow the money"
        value={trace.way}
        options={WAYS}
        onChange={(way) => session.setTrace({ way })}
      />
      <WalkStatus session={session} snapshot={snapshot} brief={brief} />
    </div>
  );
}

function WalkStatus({ session, snapshot, brief }: { session: Session; snapshot: Snapshot; brief: boolean }) {
  const { state, failed } = snapshot.walk;
  const line = walkLine(snapshot);
  const [action, act] =
    state === "walking"
      ? ["Stop", () => session.stop()]
      : state === "stopped"
        ? ["Go on", () => session.resume()]
        : state === "failed" || failed > 0
          ? ["Try again", () => session.resume()]
          : [];
  return (
    <p
      className={cx(
        s.walk,
        (state === "failed" || (state === "resting" && failed > 0)) && s.failed,
        brief && !action && "sr-only",
      )}
    >
      <span aria-hidden="true">{line}</span>
      {/* Told hop by hop, not answer by answer. */}
      <span className="sr-only" role="status">
        {walkLine(snapshot, true)}
      </span>
      {action && (
        <button type="button" className={s.inline} onClick={act}>
          {action}
        </button>
      )}
    </p>
  );
}
