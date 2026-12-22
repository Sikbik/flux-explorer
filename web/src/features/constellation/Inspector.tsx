/** Everything about the selected star, flow or fold: who it is, what moved, and where to go next. */
import { Link } from "@tanstack/react-router";
import { ArrowDownLeft, ArrowUpRight, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useAddress } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatFlux } from "@/chain/units";
import { PROTOCOL, SHIELDED, type Transfer } from "@/constellation/ledger";
import { fleetSize, ORBITS, shortAddress } from "@/constellation/look";
import { type Session, type Snapshot, UNFOLD_STEP } from "@/constellation/session";
import { payments, type Star, transfersOf } from "@/constellation/structure";
import { addressLabel } from "@/lib/labels";
import { formatDate } from "@/lib/time";
import { Amount, Button, buttonClass, CopyButton, cx, HexMark, Skeleton, TimeAgo, tierColor } from "@/ui/primitives";
import s from "./map.module.css";
import { formatRange, nameOf, plural } from "./words";

interface InspectorProps {
  session: Session;
  snapshot: Snapshot;
  onCentre: (id: string) => void;
  /** select a star and bring it into view */
  onGoTo: (id: string) => void;
}

export function Inspector(props: InspectorProps) {
  const { snapshot, session } = props;
  const { selection, structure } = snapshot;
  if (!selection) return null;
  const star = selection.type === "star" ? structure.stars[structure.indexOf.get(selection.id) ?? -1] : undefined;
  if (selection.type === "star" && !star) return null;
  const kind =
    selection.type === "link"
      ? "Payments between"
      : star!.kind === "fold"
        ? "Folded together"
        : star!.kind === "address"
          ? star!.id === snapshot.focus
            ? "Centre"
            : "Address"
          : "Not an address";
  const letter = star && snapshot.letters.get(star.id);
  return (
    <aside className={s.inspector} data-solid aria-label="Details of the selection">
      <div className={s.inspectorHead}>
        <span className={s.caption}>{kind}</span>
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
  const { structure, weights, fleets, focus, expansions } = snapshot;
  const weight = weights.stars[structure.indexOf.get(star.id)!]!;
  const isAddress = star.kind === "address";
  const summary = useAddress(isAddress ? star.id : "");
  const fleet = fleets.get(star.id);
  const expansion = expansions.get(star.id);
  const coverage = expansion?.coverage;
  const list = transfersOf(structure, weights.passes, star.id);
  const partners = new Set(list.map((t) => (t.from === star.id ? t.to : t.from)));
  const withCentre = star.id === focus ? [] : list.filter((t) => t.from === focus || t.to === focus);
  const others = structure.stars.filter(
    (other) => other.hub && other.id !== star.id && other.id !== focus && partners.has(other.id),
  );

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
          {star.id !== focus &&
            (star.hub ? (
              <Button small onClick={() => session.close(star.id)}>
                Collapse
              </Button>
            ) : (
              <Button small disabled={expansion?.state === "loading"} onClick={() => void session.open(star.id)}>
                {expansion?.state === "loading" ? `Reading ${formatCount(expansion.read)}` : "Expand"}
              </Button>
            ))}
          {star.id !== focus && (
            <Button small onClick={() => onCentre(star.id)}>
              Make centre
            </Button>
          )}
          <Link to="/address/$address" params={{ address: star.id }} className={buttonClass(true)}>
            Open address
          </Link>
        </div>
      )}
      {expansion?.state === "error" && (
        <p className={s.problem} role="alert">
          Could not read its transactions: {String((expansion.error as Error)?.message ?? expansion.error)}{" "}
          <button type="button" className={s.inline} onClick={() => void session.retry(star.id)}>
            Try again
          </button>
        </p>
      )}

      <div className={s.scroll}>
        <dl className={s.facts}>
          {isAddress && (
            <Fact label="Balance" big>
              {summary.data ? (
                <Amount value={summary.data.balance} />
              ) : summary.isError ? (
                "Unknown"
              ) : (
                <Skeleton width={110} />
              )}
            </Fact>
          )}
          <Fact label={star.id === PROTOCOL ? "Paid out here" : "Received here"}>
            <span className={s.in}>
              <Amount value={star.id === PROTOCOL ? weight.sent : weight.received} />
            </span>
          </Fact>
          {star.id !== PROTOCOL && (
            <Fact label="Sent here">
              <span className={s.out}>
                <Amount value={weight.sent} />
              </span>
            </Fact>
          )}
        </dl>
        {star.id !== PROTOCOL && <Balance received={weight.received} sent={weight.sent} />}
        <p className={s.note}>
          {weight.count === 0
            ? "Nothing on this map in this time window."
            : `${plural(weight.count, "transfer")} with ${plural(partners.size, "other")}, ${formatRange(weight.first, weight.last)}.`}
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

        {withCentre.length > 0 && <WithCentre list={withCentre} star={star.id} />}

        {others.length > 0 && (
          <section className={s.part}>
            <h3 className={s.caption}>Also deals with</h3>
            <p className={s.chips}>
              {others.map((other) => (
                <button key={other.id} type="button" className={s.inline} onClick={() => onGoTo(other.id)}>
                  {nameOf(snapshot, other.id)}
                </button>
              ))}
            </p>
          </section>
        )}

        <Transfers list={list} from={star.id} snapshot={snapshot} onGoTo={onGoTo} />

        {coverage && star.hub && (
          <p className={s.note}>
            {coverage.complete
              ? `All ${plural(coverage.read, "transaction")} read.`
              : `Read the latest ${formatCount(coverage.read)}${coverage.total && !coverage.apart ? ` of ${formatCount(coverage.total)}` : ""} transactions, back to ${coverage.oldest ? formatDate(coverage.oldest) : "the start"}.`}{" "}
            {coverage.rewards.count > 0 &&
              `${coverage.apart && !coverage.allRewards ? "Latest " : ""}${plural(coverage.rewards.count, "block reward")} (${formatFlux(coverage.rewards.value)} FLUX). `}
            {coverage.unattributed.count > 0 &&
              `${plural(coverage.unattributed.count, "transaction")} show no other side, such as payments to itself. `}
            {!coverage.complete && (
              <button
                type="button"
                className={s.inline}
                disabled={expansion?.state === "loading"}
                onClick={() => void session.readOlder(star.id)}
              >
                {expansion?.state === "loading" ? "Reading" : "Read older"}
              </button>
            )}
          </p>
        )}
      </div>
    </>
  );
}

function WithCentre({ list, star }: { list: Transfer[]; star: string }) {
  const received = list.filter((t) => t.to === star).reduce((sum, t) => sum + t.value, 0n);
  const sent = list.filter((t) => t.from === star).reduce((sum, t) => sum + t.value, 0n);
  return (
    <section className={s.part}>
      <h3 className={s.caption}>With the centre</h3>
      <dl className={s.facts}>
        {received > 0n && (
          <Fact label="It paid this address">
            <span className={s.in}>
              <Amount value={received} />
            </span>
          </Fact>
        )}
        {sent > 0n && (
          <Fact label="It was paid">
            <span className={s.out}>
              <Amount value={sent} />
            </span>
          </Fact>
        )}
      </dl>
    </section>
  );
}

function LinkDetails({ snapshot, a, b, onGoTo }: InspectorProps & { a: string; b: string }) {
  const { structure, weights } = snapshot;
  const list = transfersOf(structure, weights.passes, a, b);
  const starOf = (id: string) => structure.foldOf.get(id) ?? id;
  const paid = list.filter((t) => starOf(t.from) === a).reduce((sum, t) => sum + t.value, 0n);
  const back = list.filter((t) => starOf(t.from) === b).reduce((sum, t) => sum + t.value, 0n);
  return (
    <>
      <div className={s.pair}>
        {[a, b].map((id) => (
          <button key={id} type="button" className={cx("mono", s.inline)} onClick={() => onGoTo(id)}>
            <StarName snapshot={snapshot} id={id} />
          </button>
        ))}
      </div>
      <div className={s.scroll}>
        <dl className={s.facts}>
          <Fact name label={`${nameOf(snapshot, a)} paid`}>
            <span className={s.out}>
              <Amount value={paid} />
            </span>
          </Fact>
          <Fact name label={`${nameOf(snapshot, b)} paid`}>
            <span className={s.in}>
              <Amount value={back} />
            </span>
          </Fact>
        </dl>
        <Balance received={back} sent={paid} />
        <p className={s.note}>
          {list.length === 0
            ? "Nothing between them in this time window."
            : `${plural(list.length, "transfer")}, ${formatRange(list.at(-1)!.time, list[0]!.time)}.`}
        </p>
        <Transfers list={list} from={a} snapshot={snapshot} onGoTo={onGoTo} />
      </div>
    </>
  );
}

function FoldDetails({ session, snapshot, star, onGoTo }: InspectorProps & { star: Star }) {
  const { structure, weights } = snapshot;
  const weight = weights.stars[structure.indexOf.get(star.id)!]!;
  const inside = new Set(star.members);
  const moved = new Map<string, { value: bigint; estimated: boolean }>();
  for (const p of payments(structure, weights.passes)) {
    const member = inside.has(p.from) ? p.from : inside.has(p.to) ? p.to : null;
    if (!member) continue;
    const entry = moved.get(member) ?? { value: 0n, estimated: false };
    moved.set(member, { value: entry.value + p.value, estimated: entry.estimated || p.estimated });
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
            <Amount value={weight.received + weight.sent} />
          </Fact>
        </dl>
        <ul className={s.members}>
          {rows.slice(0, 120).map(([address, entry]) => (
            <li key={address}>
              <button type="button" className={cx("mono", s.inline)} onClick={() => onGoTo(address)}>
                {shortAddress(address)}
              </button>
              <span className="num">
                {entry.estimated && <Estimate />}
                {formatFlux(entry.value)}
              </span>
            </li>
          ))}
        </ul>
        {rows.length > 120 && <p className={s.note}>The 120 largest are listed.</p>}
      </div>
    </>
  );
}

export function Estimate() {
  return (
    <abbr
      className={s.estimate}
      title="An estimate: the transaction paid several addresses, so its amount is split evenly"
    >
      ≈
    </abbr>
  );
}

const FIRST_ROWS = 30;

function Transfers({
  list,
  from,
  snapshot,
  onGoTo,
}: {
  list: Transfer[];
  /** whose side the arrows take */
  from: string;
  snapshot: Snapshot;
  onGoTo: (id: string) => void;
}) {
  const [shown, setShown] = useState(FIRST_ROWS);
  if (list.length === 0) return null;
  const starOf = (id: string) => snapshot.structure.foldOf.get(id) ?? id;
  return (
    <section className={s.part}>
      <h3 className={s.caption}>Transfers</h3>
      <ul className={s.transfers}>
        {list.slice(0, shown).map((t) => {
          const out = t.from === from || starOf(t.from) === from;
          const other = out ? t.to : t.from;
          const special = other === PROTOCOL || other === SHIELDED;
          return (
            <li key={`${t.txid}${t.from}${t.to}`}>
              <span className={out ? s.out : s.in} title={out ? "Sent" : "Received"}>
                {out ? <ArrowUpRight size={14} /> : <ArrowDownLeft size={14} />}
                <span className="sr-only">{out ? "Sent" : "Received"}</span>
              </span>
              <span className={cx("num", s.moved)}>
                {t.estimated && <Estimate />}
                {formatFlux(t.value)}
              </span>
              {special ? (
                <span className={s.faint}>{nameOf(snapshot, other)}</span>
              ) : (
                <button type="button" className={cx("mono", s.inline, s.clip)} onClick={() => onGoTo(other)}>
                  {addressLabel(other) ?? shortAddress(other)}
                </button>
              )}
              <Link to="/tx/$txid" params={{ txid: t.txid }} className={s.when} title="Open the transaction">
                <TimeAgo time={t.time} />
              </Link>
            </li>
          );
        })}
      </ul>
      {list.length > shown && (
        <button type="button" className={s.inline} onClick={() => setShown((n) => n + 100)}>
          Show {formatCount(Math.min(100, list.length - shown))} more of {formatCount(list.length)}
        </button>
      )}
    </section>
  );
}
