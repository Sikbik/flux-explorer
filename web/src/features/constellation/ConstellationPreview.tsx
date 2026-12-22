/** A small, quiet map for the address page: the strongest relationships, and a way into the full one. */
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useIndexMissing } from "@/app/queries";
import { useSource } from "@/app/source";
import { type Room, Session, type Snapshot } from "@/constellation/session";
import { Stage } from "@/constellation/stage";
import { useDocumentVisible, useElementSize, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { cx } from "@/ui/primitives";
import s from "./preview.module.css";
import { useFleets } from "./useSession";
import { amount, nameOf, plural } from "./words";

const ROOM: Room = { fanout: [10], opened: 0, asks: 0, stars: 12 };
/** The words sit on the left of the map when there is room, and below when there is not. */
const LAYOUTS = {
  beside: { form: { axis: "x", shape: 2.6 }, insets: { top: 16, bottom: 34, left: 262, right: 30 } },
  below: { form: { axis: "x", shape: 1.5 }, insets: { top: 14, bottom: 108, left: 16, right: 16 } },
} as const;
/** Where the data source does not add up counterparties: enough for the main ties, in one or two requests. */
const GLANCE = { enough: 80, atMost: 200 };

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
    const history = source.capabilities?.counterparties ? null : GLANCE;
    const created = new Session({ source, focus: address, room: ROOM, history, ...LAYOUTS.beside.form });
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
  const layout = LAYOUTS[width > 560 ? "beside" : "below"];
  useEffect(() => session.reshape(layout.form), [session, layout]);
  useEffect(() => stage?.setInsets(layout.insets), [stage, layout]);

  return <span ref={host} className={s.host} aria-hidden="true" />;
}

function leadOf(snapshot: Snapshot): string {
  const { focus, expansions, weights, structure } = snapshot;
  const centre = expansions.get(focus);
  if (centre?.state === "error") return "Its payments could not be read just now.";
  if (centre?.state !== "ready") return "Asking with whom it dealt";
  const circle = structure.stars[0]?.circle;
  if (!circle || circle.total === 0) {
    if (!snapshot.rewards) return "No payments with other addresses yet.";
    return circle?.newest || !centre.coverage?.complete
      ? "Lately it only received block rewards."
      : "It only ever received block rewards.";
  }
  const dealt = `Dealt with ${plural(circle.total, "address", "addresses")}${circle.newest ? " lately" : ""}`;
  const strongest = structure.stars.find((star) => star.kind === "address" && star.id !== focus);
  const weight = strongest && weights.stars[structure.indexOf.get(strongest.id)!];
  if (!strongest || !weight) return `${dealt}.`;
  return `${dealt}, most with ${nameOf(snapshot, strongest.id)}: ${amount(weight.received + weight.sent)}.`;
}
