/** What the map says about itself in words: its totals, what is being read, and why it is empty. */
import { useEffect, useRef } from "react";
import { formatCount, formatFlux } from "@/chain/units";
import type { ReplayStatus } from "@/constellation/replay";
import type { Session, Snapshot } from "@/constellation/session";
import type { Signal } from "@/constellation/signal";
import type { Span } from "@/constellation/timeline";
import { formatClock, formatDate, formatShortDate } from "@/lib/time";
import { NeedsIndex } from "@/ui/NeedsIndex";
import { Button, cx, isUnsupported } from "@/ui/primitives";
import s from "./map.module.css";
import { amount, nameOf, plural } from "./words";

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Totals({ snapshot }: { snapshot: Snapshot }) {
  const { relationships, transfers, value } = snapshot.weights.totals;
  const centre = snapshot.expansions.get(snapshot.focus);
  const mapped = snapshot.whole.totals.transfers > 0;
  if (!mapped && (centre?.state === "error" || centre?.coverage?.read === 0)) return null;
  if (!mapped && centre?.state === "loading") {
    return (
      <p className={s.totals}>
        <span>Reading transactions {centre.read > 0 && <b>{formatCount(centre.read)}</b>}</span>
      </p>
    );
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
  const { focus, weights, whole, filter, expansions } = snapshot;
  const centre = expansions.get(focus);
  if (centre?.state === "error" && whole.totals.transfers === 0) {
    if (isUnsupported(centre.error)) return <NeedsIndex what="The constellation" />;
    return (
      <div className={s.message} role="alert">
        <p className={s.messageTitle}>Could not read this address</p>
        <p>{reasonOf(centre.error)}</p>
        <Button onClick={() => void session.retry(focus)}>Try again</Button>
      </div>
    );
  }
  const coverage = centre?.coverage;
  if (!coverage || expansions.size > 1) return null;
  const { read, others, complete, rewards } = coverage;
  const onlyRewards = rewards.count > 0 && others === 0;
  const filtered = filter.window !== null || filter.min > 0n;
  if (!onlyRewards && (filtered || weights.totals.transfers > 0 || centre.state === "loading")) return null;
  const nothing = !onlyRewards && read === 0 && complete;
  const [title, text] = onlyRewards
    ? complete
      ? ["This address only has block rewards", "The protocol pays them, so nobody else is on this map."]
      : ["Only block rewards so far", "The protocol pays them. Payments to other addresses lie further back."]
    : nothing
      ? ["Nothing has reached this address yet", "It has no transactions, so there is no one to map."]
      : [
          complete ? "No payments with other addresses" : "No payments found yet",
          "Nobody else can be seen in what was read.",
        ];
  return (
    <div className={cx(s.message, !nothing && s.messageBrief)}>
      <p className={s.messageTitle}>{title}</p>
      <p className={s.messageText}>{text}</p>
      {!complete && (
        <Button small disabled={centre.state === "loading"} onClick={() => void session.readOlder(focus)}>
          {centre.state === "loading" ? "Reading" : "Read older"}
        </Button>
      )}
    </div>
  );
}

/** Which histories are being read, and which could not be. */
export function Progress({ session, snapshot }: { session: Session; snapshot: Snapshot }) {
  const reading = [...snapshot.expansions].filter(([, e]) => e.state === "loading");
  const failed = [...snapshot.expansions].find(([, e]) => e.state === "error");
  return (
    <span className={s.status} role="status">
      {reading.map(([id, { read }]) => (
        <span key={id} className={s.reading}>
          Reading {nameOf(snapshot, id)}
          {read > 0 && `, ${formatCount(read)}`}
        </span>
      ))}
      {failed && snapshot.whole.totals.transfers > 0 && (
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
