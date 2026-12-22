/** A small, quiet map for the address page: the strongest relationships, and a way into the full one. */
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useIndexMissing } from "@/app/queries";
import { useSource } from "@/app/source";
import { Session, type Snapshot } from "@/constellation/session";
import { Stage } from "@/constellation/stage";
import { useDocumentVisible, useElementSize, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { cx } from "@/ui/primitives";
import s from "./preview.module.css";
import { useFleets } from "./useSession";
import { amount, nameOf, plural } from "./words";

/** Enough for the main ties, and only one or two requests. */
const DEPTH = { enough: 80, atMost: 200 };
const ROOM = { centre: 9, others: 0 };

export function ConstellationPreview(props: { address: string; className?: string }) {
  return useIndexMissing() ? null : <Preview {...props} />;
}

function Preview({ address, className }: { address: string; className?: string }) {
  const root = useRef<HTMLAnchorElement>(null);
  const near = useOnScreen(root, "120px");
  const [wanted, setWanted] = useState(false);
  const [lead, setLead] = useState("See who this address pays and who pays it.");
  // Read nothing until the preview comes into view, then keep it.
  useEffect(() => {
    if (near) setWanted(true);
  }, [near]);
  return (
    <Link ref={root} to="/constellation/$address" params={{ address }} className={cx(s.preview, className)}>
      {wanted && <Miniature key={address} address={address} onLead={setLead} />}
      <span className={s.words}>
        <span className={s.caption}>Constellation</span>
        <span className={s.lead}>{lead}</span>
        <span className={s.open}>Open the map</span>
      </span>
    </Link>
  );
}

function Miniature({ address, onLead }: { address: string; onLead: (text: string) => void }) {
  const source = useSource();
  const fleets = useFleets();
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const created = new Session({ source, focus: address, axis: "x", room: ROOM, depth: DEPTH, widen: 1.7 });
    setSession(created);
    void created.open(address);
    return () => created.dispose();
  }, [source, address]);
  useEffect(() => {
    if (fleets.size > 0) session?.setFleets(fleets);
  }, [session, fleets]);
  return session && <Drawn session={session} onLead={onLead} />;
}

function Drawn({ session, onLead }: { session: Session; onLead: (text: string) => void }) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const host = useRef<HTMLSpanElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const reduced = useReducedMotion();
  const onScreen = useOnScreen(host, "0px");
  const visible = useDocumentVisible();
  const { width } = useElementSize(host);
  const initial = useRef(reduced);
  const lead = leadOf(snapshot);

  useEffect(() => {
    if (!host.current) return;
    let created: Stage;
    try {
      created = new Stage(host.current, { still: initial.current, interactive: false, labels: 7 });
    } catch {
      // Without WebGL2 the words remain.
      return;
    }
    setStage(created);
    return () => {
      created.dispose();
      setStage(null);
    };
  }, []);
  useEffect(() => onLead(lead), [onLead, lead]);
  useEffect(() => stage?.show(snapshot), [stage, snapshot]);
  useEffect(() => stage?.setStill(reduced), [stage, reduced]);
  useEffect(() => stage?.setPaused(!onScreen || !visible), [stage, onScreen, visible]);
  useEffect(() => {
    // The words sit on the left when there is room, below when there is not.
    stage?.setInsets(
      width > 560 ? { top: 16, bottom: 34, left: 262, right: 30 } : { top: 14, bottom: 108, left: 16, right: 16 },
    );
  }, [stage, width]);

  return <span ref={host} className={s.host} aria-hidden="true" />;
}

function leadOf(snapshot: Snapshot): string {
  const { focus, expansions, weights, structure } = snapshot;
  const centre = expansions.get(focus);
  if (centre?.state === "error") return "Its payments could not be read just now.";
  if (centre?.state !== "ready") return "Reading who it deals with";
  const { totals } = weights;
  if (totals.transfers === 0) {
    const coverage = centre.coverage;
    if (!coverage || coverage.rewards.count === 0 || coverage.others > 0)
      return "No payments with other addresses yet.";
    return coverage.complete ? "It only ever received block rewards." : "Lately it only received block rewards.";
  }
  const strongest = structure.stars.find((star) => star.kind === "address" && star.id !== focus);
  // The map then shows where the rewards come from, which is not an address it deals with.
  if (!strongest && snapshot.rewards) return "Lately it only received block rewards.";
  const most = strongest ? structure.indexOf.get(strongest.id) : undefined;
  const weight = most === undefined ? undefined : weights.stars[most];
  return strongest && weight
    ? `Dealt with ${plural(totals.relationships, "address", "addresses")} lately, most with ${nameOf(snapshot, strongest.id)}: ${amount(weight.received + weight.sent)}.`
    : `Dealt with ${plural(totals.relationships, "address", "addresses")} lately.`;
}
