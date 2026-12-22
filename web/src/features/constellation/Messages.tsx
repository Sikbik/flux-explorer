/** What the map says about itself in words: its totals, what is being read, and why it is empty. */
import { type ReactNode, useEffect, useRef } from "react";
import { formatCount, formatFlux } from "@/chain/units";
import { starName } from "@/constellation/look";
import type { ReplayStatus } from "@/constellation/replay";
import type { Session, Snapshot } from "@/constellation/session";
import type { Signal } from "@/constellation/signal";
import type { Span } from "@/constellation/timeline";
import { formatClock, formatDate, formatShortDate } from "@/lib/time";
import { NeedsIndex } from "@/ui/NeedsIndex";
import { Button, cx, isUnsupported } from "@/ui/primitives";
import s from "./map.module.css";
import { amount, nameOf, plural } from "./words";

export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Totals({ snapshot }: { snapshot: Snapshot }) {
  const { relationships, transfers, value } = snapshot.weights.totals;
  if (snapshot.whole.totals.relationships === 0) {
    const asking = snapshot.expansions.get(snapshot.focus)?.state === "loading";
    return asking && <p className={s.totals}>Asking with whom it dealt</p>;
  }
  return (
    <p className={s.totals}>
      <Total n={relationships} one="relationship" />
      <Total n={transfers} one="transfer" />
      <span>
        <b>{formatFlux(value, { compact: true })}</b> FLUX
      </span>
    </p>
  );
}

const Total = ({ n, one }: { n: number; one: string }) => (
  <span>
    <b>{formatCount(n)}</b> {n === 1 ? one : `${one}s`}
  </span>
);

/** Why there is nothing, or nobody, to see around the centre. */
export function Notice({ session, snapshot }: { session: Session; snapshot: Snapshot }) {
  const { focus, structure, expansions, trace } = snapshot;
  const centre = expansions.get(focus);
  // Rewards come from no one, so whoever only gets those is alone.
  if (structure.stars.some((star) => star.hop > 0 && star.kind !== "protocol")) return null;
  if (centre?.state === "error") {
    if (isUnsupported(centre.error)) return <NeedsIndex what="The constellation" />;
    return (
      <Message title="Could not read this address" text={reasonOf(centre.error)} alert>
        <Button onClick={() => void session.retry(focus)}>Try again</Button>
      </Message>
    );
  }
  const circle = structure.stars[0]?.circle;
  if (!circle || !centre?.coverage) return null;
  if (circle.named > 0) {
    const [title, text] =
      trace.way === "sources"
        ? ["No other address paid this one", "All its payments went out."]
        : ["This address paid no other", "All its payments came in."];
    return (
      <Message title={title} text={text}>
        <Button small onClick={() => session.setTrace({ way: "both" })}>
          Show both ways
        </Button>
      </Message>
    );
  }
  const { read, rewards, complete } = centre.coverage;
  if (complete) {
    if (rewards.count > 0) {
      const text = "The protocol pays them, so nobody else is on this map.";
      return <Message brief title="This address only has block rewards" text={text} />;
    }
    return read === 0 ? (
      <Message title="Nothing has reached this address yet" text="It has no transactions, so there is no one to map." />
    ) : (
      <Message brief title="No payments with other addresses" text="Its transactions name nobody else." />
    );
  }
  const [title, text] =
    rewards.count > 0
      ? ["Only block rewards so far", "The protocol pays them. Payments to other addresses lie further back."]
      : ["No payments found yet", "Nobody else can be seen in what was read."];
  return (
    <Message brief title={title} text={text}>
      <Button small disabled={centre.state === "loading"} onClick={() => void session.readOlder(focus)}>
        {centre.state === "loading" ? "Reading" : "Read older"}
      </Button>
    </Message>
  );
}

function Message({
  title,
  text,
  brief,
  alert,
  children,
}: {
  title: string;
  text: string;
  /** one line where there is little room, because the map still shows something */
  brief?: boolean;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={cx(s.message, brief && s.messageBrief)} role={alert ? "alert" : undefined}>
      <p className={s.messageTitle}>{title}</p>
      <p className={s.messageText}>{text}</p>
      {children}
    </div>
  );
}

/** How the search for an address and its trail is going. It is told where the address was asked for. */
export function QuestLine({
  session,
  snapshot: { quest },
  onStart,
}: {
  session: Session;
  snapshot: Snapshot;
  onStart: (address: string) => void;
}) {
  const name = quest && <span className="mono">{starName(quest.address)}</span>;
  const canLook = session.source.capabilities?.graph;
  return (
    <p className={cx(s.quest, quest?.state === "looking" && s.questing)} role="status">
      {quest?.state === "looking" && <span>Looking for a trail to {name}</span>}
      {quest?.state === "none" && (
        <span>
          {canLook ? "No trail leads to" : "This map does not have"} {name}
        </span>
      )}
      {quest?.state === "failed" && <span className={s.failed}>Could not look for a trail to {name}</span>}
      {quest && quest.state !== "looking" && (
        <>
          {quest.state === "failed" ? (
            <button type="button" className={s.inline} onClick={() => void session.seek(quest.address)}>
              Try again
            </button>
          ) : (
            <button type="button" className={s.inline} onClick={() => onStart(quest.address)}>
              Start a map from it
            </button>
          )}
          <button type="button" className={s.inline} onClick={() => session.giveUp()}>
            Dismiss
          </button>
        </>
      )}
    </p>
  );
}

/** Which histories are being read, and which could not be. */
export function Progress({ session, snapshot }: { session: Session; snapshot: Snapshot }) {
  const reading = [...snapshot.expansions].filter(([, e]) => e.state === "loading");
  const failed = [...snapshot.expansions].find(([, e]) => e.state === "error");
  return (
    <span className={s.status} role="status">
      {reading.map(([id]) => (
        <span key={id} className={s.reading}>
          Reading the transactions of {nameOf(snapshot, id)}
        </span>
      ))}
      {failed && snapshot.whole.totals.relationships > 0 && (
        <span className={s.failed}>
          Could not read {nameOf(snapshot, failed[0])}: {reasonOf(failed[1].error)}{" "}
          <button type="button" className={s.inline} onClick={() => void session.retry(failed[0])}>
            Try again
          </button>
        </span>
      )}
    </span>
  );
}

/** A history shorter than this is told in hours. */
const BRIEF = 3 * 86_400;

/** The moment history has reached, large and thin over the map. Written straight to the page. */
export function ReplayDate({ replay, span }: { replay: Signal<ReplayStatus | null>; span: Span | null }) {
  const date = useRef<HTMLParagraphElement>(null);
  const sum = useRef<HTMLParagraphElement>(null);
  const brief = span !== null && span.to - span.from < BRIEF;
  useEffect(() => {
    const show = (status: ReplayStatus | null) => {
      if (!status || !date.current || !sum.current) return;
      const { time } = status;
      const now = brief ? `${formatShortDate(time)}, ${formatClock(time).slice(0, 5)}` : formatDate(time);
      if (date.current.textContent !== now) date.current.textContent = now;
      const text = `${plural(status.transfers, "transfer")}, ${amount(status.value)} moved`;
      if (sum.current.textContent !== text) sum.current.textContent = text;
    };
    show(replay.value);
    return replay.subscribe(show);
  }, [replay, brief]);
  return (
    <div className={s.replayDate} data-solid>
      <p ref={date} className={s.bigDate} />
      <p ref={sum} className={s.bigSum} />
    </div>
  );
}
