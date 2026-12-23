/** Everything about the selected star, flow or fold: who it is, how it is tied to the centre, and what moved. */
import { Link } from "@tanstack/react-router";
import { ArrowDownLeft, ArrowUpRight, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useAddress, useCapabilities } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatFlux, zat } from "@/chain/units";
import { PROTOCOL, SHIELDED, type Transfer } from "@/constellation/ledger";
import { fleetSize, ORBITS, shortAddress } from "@/constellation/look";
import { type Session, type Snapshot, UNFOLD_STEP } from "@/constellation/session";
import { dealingsOf, dealingWith, type Leg, legsOf, payments, type Star, transfersOf } from "@/constellation/structure";
import { addressLabel } from "@/lib/labels";
import { formatDate } from "@/lib/time";
import {
  Amount,
  Button,
  buttonClass,
  CopyButton,
  cx,
  HexMark,
  Moment,
  Skeleton,
  TimeAgo,
  tierColor,
} from "@/ui/primitives";
import { reasonOf } from "./Messages";
import s from "./map.module.css";
import { usePairHistory } from "./usePairHistory";
import { busyLine, circleLine, formatRange, nameOf, plural, starOf, trailNotes } from "./words";

interface InspectorProps {
  session: Session;
  snapshot: Snapshot;
  onCentre: (id: string) => void;
  /** select a star and bring it into view */
  onGoTo: (id: string) => void;
}

export function Inspector(props: InspectorProps) {
  const { snapshot, session } = props;
  const { selection } = snapshot;
  if (!selection) return null;
  const star = selection.type === "star" ? starOf(snapshot, selection.id) : undefined;
  if (selection.type === "star" && !star) return null;
  const letter = star && snapshot.letters.get(star.id);
  return (
    <aside className={s.inspector} data-solid aria-label="Details of the selection">
      <div className={s.inspectorHead}>
        <span className={s.caption}>{star ? kindOfStar(star) : "Payments between"}</span>
        {letter && (
          <span className={s.letter} title="Its place among the addresses the centre exchanged the most FLUX with">
            {letter}
          </span>
        )}
        <span className={s.rule} aria-hidden="true" />
        <button type="button" className={s.close} aria-label="Close details" onClick={() => session.select(null)}>
          <X size={16} />
        </button>
      </div>
      {selection.type === "link" ? (
        <LinkDetails key={`${selection.a}|${selection.b}`} {...props} a={selection.a} b={selection.b} />
      ) : star!.kind === "fold" ? (
        <FoldDetails key={star!.id} {...props} star={star!} />
      ) : (
        <StarDetails key={star!.id} {...props} star={star!} />
      )}
    </aside>
  );
}

function kindOfStar({ kind, hop }: Star): string {
  if (kind === "fold") return "Folded together";
  if (kind !== "address") return "Not an address";
  return hop === 0 ? "Centre" : `${plural(hop, "hop")} out`;
}

/** A star's name behind its Greek letter, as on the map. */
export function StarName({ snapshot, id }: { snapshot: Snapshot; id: string }) {
  const letter = snapshot.letters.get(id);
  return (
    <>
      {letter && <span className={s.letter}>{letter}</span>}
      {nameOf(snapshot, id)}
    </>
  );
}

function StarLink({ snapshot, id, onGoTo }: { snapshot: Snapshot; id: string; onGoTo: (id: string) => void }) {
  return (
    <button type="button" className={cx("mono", s.inline, s.clip)} onClick={() => onGoTo(id)}>
      <StarName snapshot={snapshot} id={id} />
    </button>
  );
}

function Name({ id }: { id: string }) {
  const label = addressLabel(id);
  const address = (
    <>
      {id}
      <span className={s.copy}>
        <CopyButton value={id} label="Copy address" />
      </span>
    </>
  );
  return (
    <div className={s.identity}>
      {label ? (
        <>
          <h2 className={s.role}>{label}</h2>
          <p className={cx("mono", s.address)}>{address}</p>
        </>
      ) : (
        <h2 className={cx("mono", s.addressBig)}>{address}</h2>
      )}
    </div>
  );
}

function Fact({
  label,
  big,
  name,
  children,
}: {
  label: string;
  big?: boolean;
  /** the label holds an address, whose capitals matter */
  name?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx(s.fact, big && s.factBig, name && s.factName)}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Received against sent, as one line split in two. */
function Balance({ received, sent }: { received: bigint; sent: bigint }) {
  const total = received + sent;
  if (total === 0n) return null;
  const share = Number((received * 1000n) / total) / 10;
  return (
    <div className={s.split} aria-hidden="true">
      <span style={{ width: `${share}%` }} />
      <span style={{ width: `${100 - share}%` }} />
    </div>
  );
}

function StarDetails({ session, snapshot, star, onCentre, onGoTo }: InspectorProps & { star: Star }) {
  const { structure, weights, fleets, expansions } = snapshot;
  const weight = weights.stars[structure.indexOf.get(star.id)!]!;
  const isAddress = star.kind === "address";
  const isCentre = star.hop === 0;
  const summary = useAddress(isAddress ? star.id : "");
  const fleet = fleets.get(star.id);
  const expansion = expansions.get(star.id);
  const partners = dealingsOf(structure, weights, star.id).length;

  return (
    <>
      {isAddress ? (
        <Name id={star.id} />
      ) : (
        <div className={s.identity}>
          <h2 className={s.role}>{nameOf(snapshot, star.id)}</h2>
          <p className={s.note}>
            {star.id === PROTOCOL
              ? "New coins the protocol pays to FluxNode operators and the dev fund with every block. No address sends them."
              : "FLUX that went into the shielded pool or came out of it. The other side of these payments is private."}
          </p>
        </div>
      )}

      {isAddress && (
        <div className={s.actions}>
          {!isCentre &&
            (star.hub ? (
              <Button small onClick={() => session.close(star.id)}>
                Collapse
              </Button>
            ) : (
              <Button small disabled={expansion?.state === "loading"} onClick={() => void session.open(star.id)}>
                {expansion?.state === "loading" ? "Reading" : "Expand"}
              </Button>
            ))}
          {!isCentre && (
            <Button small onClick={() => onCentre(star.id)}>
              Make centre
            </Button>
          )}
          <Link to="/address/$address" params={{ address: star.id }} className={buttonClass(true)}>
            Open<span className={s.spare}> address</span>
          </Link>
        </div>
      )}
      {expansion?.state === "error" && (
        <p className={s.problem} role="alert">
          Could not read its transactions: {reasonOf(expansion.error)}{" "}
          <button type="button" className={s.inline} onClick={() => void session.retry(star.id)}>
            Try again
          </button>
        </p>
      )}

      <div className={s.scroll}>
        {star.busy && (
          <p className={s.note}>
            {busyLine(star)}. The money of many people mixes in an address like that, so the map does not go on from it
            unless you expand it.
          </p>
        )}
        {!isCentre && isAddress && <Trail {...{ session, snapshot, star, onGoTo }} />}
        <dl className={s.facts}>
          {isAddress && (
            <Fact label="Balance" big>
              {summary.data || star.balance !== null ? (
                <Amount value={summary.data?.balance ?? star.balance!} />
              ) : summary.isError ? (
                "Unknown"
              ) : (
                <Skeleton width={110} />
              )}
            </Fact>
          )}
          <Fact label={star.id === PROTOCOL ? "Paid out here" : "Received here"}>
            <span className={s.in}>
              <Mark {...weight} />
              <Amount value={star.id === PROTOCOL ? weight.sent : weight.received} />
            </span>
          </Fact>
          {star.id !== PROTOCOL && (
            <Fact label="Sent here">
              <span className={s.out}>
                <Mark {...weight} />
                <Amount value={weight.sent} />
              </span>
            </Fact>
          )}
        </dl>
        {star.id !== PROTOCOL && <Balance received={weight.received} sent={weight.sent} />}
        <p className={s.note}>
          {weight.count === 0
            ? "Nothing on this map in this time window."
            : `${plural(weight.count, "transfer")} with ${plural(partners, "other")}, ${formatRange(weight.first, weight.last)}.`}
        </p>

        {fleet && fleetSize(fleet) > 0 && (
          <section className={s.part}>
            <h3 className={s.caption}>{plural(fleetSize(fleet), "FluxNode")}</h3>
            <ul className={s.fleet}>
              {ORBITS.filter((tier) => fleet[tier] > 0).map((tier) => (
                <li key={tier}>
                  <HexMark color={tierColor(tier)} size={11} />
                  {formatCount(fleet[tier])} {TIER_INFO[tier].name}
                </li>
              ))}
            </ul>
          </section>
        )}

        <Ties snapshot={snapshot} star={star} onGoTo={onGoTo} />
        <Transfers {...{ snapshot, onGoTo }} from={star.id} />
        {isAddress && <ReadSoFar session={session} snapshot={snapshot} star={star} />}
      </div>
    </>
  );
}

/**
 * The way the money took between a star and the centre, one step per hop. It is written in the order the money
 * ran, so it reads downwards: from a payer to the centre, or from the centre to whoever was paid. The colours are
 * those of the map, which take the point of view of the star.
 */
function Trail({ session, snapshot, star, onGoTo }: Omit<InspectorProps, "onCentre"> & { star: Star }) {
  const { structure, weights, focus } = snapshot;
  const legs = legsOf(structure, weights, star.id);
  if (legs.length === 0) return null;
  const inward = legs.at(-1)!.inward;
  const steps = inward ? legs : legs.toReversed();
  const stop = (id: string) => (
    <li key={id} className={cx(s.stop, id === focus && s.stopCentre)}>
      {id === star.id ? (
        <span className={s.stopHere}>This address</span>
      ) : id === focus ? (
        <button type="button" className={s.inline} onClick={() => onGoTo(id)}>
          The centre
        </button>
      ) : (
        <StarLink snapshot={snapshot} id={id} onGoTo={onGoTo} />
      )}
    </li>
  );
  return (
    <section className={s.part}>
      <h3 className={s.caption}>{legs.length > 1 ? "Trail to the centre" : "With the centre"}</h3>
      <ol className={s.trail}>
        {stop(inward ? star.id : focus)}
        {steps.map((leg) => [
          <li
            key={`${leg.outer}|${leg.inner}`}
            className={cx(s.leg, leg.inward ? s.out : s.in, leg.inward !== inward && s.legUp)}
          >
            <Step leg={leg} onOpen={() => session.select({ type: "link", a: leg.outer, b: leg.inner })} />
          </li>,
          stop(inward ? leg.inner : leg.outer),
        ])}
      </ol>
      {trailNotes(snapshot, legs).map((note) => (
        <p key={note} className={s.note}>
          {note}
        </p>
      ))}
    </section>
  );
}

function Step({ leg, onOpen }: { leg: Leg; onOpen: () => void }) {
  if (leg.count === 0)
    return <span className={s.faint}>{leg.open ? "Dates not read" : "Not in this time window"}</span>;
  return (
    <>
      <span className={s.legAmount}>
        <Mark {...leg} />
        <Amount value={leg.value} decimals={2} />
      </span>
      <button type="button" className={s.legWhen} title="See the payments between the two" onClick={onOpen}>
        {plural(leg.count, "transfer")}, {formatRange(leg.first, leg.last)}
      </button>
      {leg.back > 0n && (
        <span className={s.faint}>
          <Amount value={leg.back} decimals={2} /> came back
        </span>
      )}
    </>
  );
}

const FIRST_TIES = 8;

/** With whom on the map a star deals: what came in on the left, what went out on the right, like on the map. */
function Ties({ snapshot, star, onGoTo }: Omit<InspectorProps, "onCentre" | "session"> & { star: Star }) {
  const [all, setAll] = useState(false);
  const dealings = dealingsOf(snapshot.structure, snapshot.weights, star.id);
  // One tie is told by the trail already.
  if (dealings.length < 2) return null;
  return (
    <section className={s.part}>
      <table className={s.ties}>
        <caption>
          <span className={s.caption}>Deals with</span>
        </caption>
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Address</span>
            </th>
            <th scope="col">Received</th>
            <th scope="col">Sent</th>
          </tr>
        </thead>
        <tbody>
          {dealings.slice(0, all ? undefined : FIRST_TIES).map((dealing) => (
            <tr key={dealing.id}>
              <th scope="row">
                <StarLink snapshot={snapshot} id={dealing.id} onGoTo={onGoTo} />
              </th>
              <td className={s.in}>
                {dealing.received > 0n && <Amount value={dealing.received} compact unit={false} />}
              </td>
              <td className={s.out}>{dealing.sent > 0n && <Amount value={dealing.sent} compact unit={false} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!all && dealings.length > FIRST_TIES && (
        <button type="button" className={s.inline} onClick={() => setAll(true)}>
          Show all {formatCount(dealings.length)}
        </button>
      )}
    </section>
  );
}

/** How much of an address is known, and a way to know more. */
function ReadSoFar({ session, snapshot, star }: Pick<InspectorProps, "session" | "snapshot"> & { star: Star }) {
  const { structure, weights, expansions } = snapshot;
  const { state, coverage } = expansions.get(star.id) ?? {};
  const read = (label: string) => (
    <button
      type="button"
      className={s.inline}
      disabled={state === "loading"}
      onClick={() => void session.readOlder(star.id)}
    >
      {state === "loading" ? "Reading" : label}
    </button>
  );
  const circle = star.circle && <p className={s.note}>{circleLine(star)}.</p>;
  if (!coverage) {
    const known = weights.stars[structure.indexOf.get(star.id)!]!.count;
    const listed = transfersOf(structure, weights.passes, star.id).length;
    return (
      <>
        {circle}
        {known > listed && (
          <p className={s.note}>
            {listed === 0
              ? "Its single transactions have not been read, only sums are known."
              : `The other ${plural(known - listed, "transfer")} are known only as sums.`}{" "}
            {read("Read its transactions")}
          </p>
        )}
      </>
    );
  }
  const { complete, total, apart, oldest, rewards, allRewards, unattributed } = coverage;
  return (
    <>
      {circle}
      <p className={s.note}>
        {complete
          ? `All ${plural(coverage.read, "transaction")} read.`
          : `Read the latest ${formatCount(coverage.read)}${total && !apart ? ` of ${formatCount(total)}` : ""} transactions${oldest ? `, back to ${formatDate(oldest)}` : ""}.`}{" "}
        {rewards.count > 0 &&
          `${apart && !allRewards ? "Latest " : ""}${plural(rewards.count, "block reward")} (${formatFlux(rewards.value)} FLUX). `}
        {unattributed.count > 0 &&
          `${plural(unattributed.count, "transaction")} show no other side, such as payments to itself. `}
        {!complete && read("Read older")}
      </p>
    </>
  );
}

function LinkDetails({ snapshot, a, b, onGoTo }: InspectorProps & { a: string; b: string }) {
  const { structure, weights } = snapshot;
  const dealing = dealingWith(structure, weights, a, b);
  const listed = transfersOf(structure, weights.passes, a, b).length;
  const { pairHistory } = useCapabilities();
  /** the data source can look for what went between two addresses */
  const pairs = pairHistory && [a, b].every((id) => starOf(snapshot, id)?.kind === "address");
  return (
    <>
      <h2 className={s.pair}>
        <StarLink snapshot={snapshot} id={a} onGoTo={onGoTo} />
        <span className="sr-only"> and </span>
        <StarLink snapshot={snapshot} id={b} onGoTo={onGoTo} />
      </h2>
      <div className={s.scroll}>
        <dl className={s.facts}>
          <Fact name label={`${nameOf(snapshot, a)} paid`}>
            <span className={s.out}>
              <Mark {...dealing} />
              <Amount value={dealing.sent} />
            </span>
          </Fact>
          <Fact name label={`${nameOf(snapshot, b)} paid`}>
            <span className={s.in}>
              <Mark {...dealing} />
              <Amount value={dealing.received} />
            </span>
          </Fact>
        </dl>
        <Balance received={dealing.received} sent={dealing.sent} />
        <p className={s.note}>
          {dealing.count === 0
            ? "Nothing between them in this time window."
            : `${plural(dealing.count, "transfer")}, ${formatRange(dealing.first, dealing.last)}.`}
          {!pairs &&
            dealing.count > listed &&
            ` ${listed === 0 ? "They are" : `${formatCount(dealing.count - listed)} of them are`} known only as a sum. Expand one of the two to read its transactions.`}
        </p>
        {pairs ? (
          <PairTransfers snapshot={snapshot} a={a} b={b} />
        ) : (
          <Transfers {...{ snapshot, onGoTo }} from={a} with={b} />
        )}
      </div>
    </>
  );
}

function FoldDetails({ session, snapshot, star, onGoTo }: InspectorProps & { star: Star }) {
  const { structure, weights } = snapshot;
  const weight = weights.stars[structure.indexOf.get(star.id)!]!;
  const inside = new Set(star.members);
  const moved = new Map<string, { value: bigint; open: boolean; estimated: boolean }>();
  for (const { from, to, value, open, estimated } of payments(structure, weights)) {
    const member = inside.has(from) ? from : inside.has(to) ? to : null;
    if (!member) continue;
    const sum = moved.get(member) ?? { value: 0n, open: false, estimated: false };
    moved.set(member, {
      value: sum.value + value,
      open: sum.open || open,
      estimated: sum.estimated || estimated,
    });
  }
  const rows = [...moved].sort(([, x], [, y]) => (y.value > x.value ? 1 : -1));
  const senders = star.id.startsWith("fold:in");
  return (
    <>
      <div className={s.identity}>
        <h2 className={s.role}>{nameOf(snapshot, star.id)}</h2>
        <p className={s.note}>
          The smaller addresses that {senders ? "pay" : "are paid by"} {nameOf(snapshot, star.home!)}, folded to keep
          the map readable.
        </p>
      </div>
      <div className={s.actions}>
        <Button small onClick={() => session.unfold(star.id)}>
          Bring out {star.members.length > UNFOLD_STEP ? `the largest ${UNFOLD_STEP}` : "all"}
        </Button>
      </div>
      <div className={s.scroll}>
        <dl className={s.facts}>
          <Fact label="Moved in total">
            <Mark {...weight} />
            <Amount value={weight.received + weight.sent} />
          </Fact>
        </dl>
        <ul className={s.members}>
          {rows.slice(0, 120).map(([address, sum]) => (
            <li key={address}>
              <button type="button" className={cx("mono", s.inline)} onClick={() => onGoTo(address)}>
                {shortAddress(address)}
              </button>
              <span className="num">
                <Mark {...sum} />
                {formatFlux(sum.value)}
              </span>
            </li>
          ))}
        </ul>
        {rows.length > 120 && <p className={s.note}>The 120 largest are listed.</p>}
      </div>
    </>
  );
}

/** What keeps an amount from being exact. */
export function Mark({ open, estimated }: { open?: boolean; estimated: boolean }) {
  if (!open && !estimated) return null;
  const why = open
    ? "At least this much: some of its payments moved on dates that were not read"
    : "An estimate: several addresses share a transaction, so its amount is split between them";
  return (
    <abbr className={s.estimate} title={why}>
      {open ? "≥" : "≈"}
    </abbr>
  );
}

/** One payment: which way it went, how much, something about it, and when. */
function TransferRow({
  txid,
  time,
  value,
  estimated,
  out,
  what,
  children,
}: Pick<Transfer, "txid" | "time" | "value" | "estimated"> & { out: boolean; what: string; children: ReactNode }) {
  return (
    <li>
      <span className={out ? s.out : s.in} title={what}>
        {out ? <ArrowUpRight size={14} /> : <ArrowDownLeft size={14} />}
        <span className="sr-only">{what}</span>
      </span>
      <span className={cx("num", s.moved)}>
        <Mark estimated={estimated} />
        {formatFlux(value)}
      </span>
      {children}
      <Link to="/tx/$txid" params={{ txid }} className={s.when} title="Open the transaction">
        <TimeAgo time={time} />
      </Link>
    </li>
  );
}

/** Every payment between two addresses, asked for page by page, whether the map has read them or not. */
function PairTransfers({ snapshot, a, b }: { snapshot: Snapshot; a: string; b: string }) {
  const history = usePairHistory(a, b);
  const { window } = snapshot.filter;
  const all = history.data?.pages.flatMap((page) => page.items) ?? [];
  const list = window ? all.filter(({ time }) => time >= window.from && time <= window.to) : all;
  // They come newest first, so once there is one from before the window, the rest is older still.
  const more = history.hasNextPage && !(window && all.at(-1)!.time < window.from);
  if (history.isPending) return <p className={s.note}>Reading what went between them</p>;
  return (
    <section className={s.part}>
      <h3 className={s.caption}>Transfers</h3>
      <ul className={s.transfers}>
        {list.map(({ txid, time, sent, received }) => {
          const out = sent !== "0";
          const what = `${nameOf(snapshot, out ? a : b)} paid`;
          const value = zat(out ? sent : received);
          return (
            <TransferRow key={txid} {...{ txid, time, value, out, what }} estimated={false}>
              <Moment date time={time} className={s.faint} />
            </TransferRow>
          );
        })}
      </ul>
      {history.isError && (
        <p className={s.problem} role="alert">
          Could not read what went between them: {reasonOf(history.error)}
        </p>
      )}
      {(more || history.isError) && (
        <button
          type="button"
          className={s.inline}
          disabled={history.isFetching}
          onClick={() => void (all.length > 0 ? history.fetchNextPage() : history.refetch())}
        >
          {history.isFetching ? "Reading" : history.isError ? "Try again" : "Show older ones"}
        </button>
      )}
    </section>
  );
}

const FIRST_ROWS = 30;

/** The single transactions of a star, or between two, as far as they were read. */
function Transfers({
  from,
  with: other,
  snapshot,
  onGoTo,
}: {
  /** whose side the arrows take */
  from: string;
  with?: string;
  snapshot: Snapshot;
  onGoTo: (id: string) => void;
}) {
  const [shown, setShown] = useState(FIRST_ROWS);
  const { structure, weights } = snapshot;
  const list = transfersOf(structure, weights.passes, from, other);
  if (list.length === 0) return null;
  const row = (t: Transfer) => {
    const out = (structure.foldOf.get(t.from) ?? t.from) === from;
    const partner = out ? t.to : t.from;
    return (
      <TransferRow key={`${t.txid}${t.from}${t.to}`} {...t} out={out} what={out ? "Sent" : "Received"}>
        {partner === PROTOCOL || partner === SHIELDED ? (
          <span className={s.faint}>{nameOf(snapshot, partner)}</span>
        ) : (
          <button type="button" className={cx("mono", s.inline, s.clip)} onClick={() => onGoTo(partner)}>
            {addressLabel(partner) ?? shortAddress(partner)}
          </button>
        )}
      </TransferRow>
    );
  };
  return (
    <section className={s.part}>
      <h3 className={s.caption}>Transfers</h3>
      <ul className={s.transfers}>{list.slice(0, shown).map(row)}</ul>
      {list.length > shown && (
        <button type="button" className={s.inline} onClick={() => setShown((n) => n + 100)}>
          Show {formatCount(Math.min(100, list.length - shown))} more of {formatCount(list.length)}
        </button>
      )}
    </section>
  );
}
