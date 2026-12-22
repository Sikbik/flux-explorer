/** Where a map begins: type an address, or pick a bright star from the sky. */
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { type FormEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { useCapabilities, useIndexMissing, useRegistry, useRichList } from "@/app/queries";
import { isShieldedAddress, transparentKind } from "@/chain/address";
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS } from "@/chain/protocol";
import { fluxNumber, formatFlux, zat } from "@/chain/units";
import { fleetSize, shortAddress } from "@/constellation/look";
import { type SkyStar, skySnapshot } from "@/constellation/sky";
import { Stage } from "@/constellation/stage";
import { useDocumentVisible, useMediaQuery, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { addressLabel } from "@/lib/labels";
import { NeedsIndex } from "@/ui/NeedsIndex";
import { cx, Skeleton } from "@/ui/primitives";
import s from "./map.module.css";
import { useFleets } from "./useSession";
import { plural } from "./words";

interface Suggestion {
  address: string;
  why: string;
  /** sizes its star, in zatoshis */
  weight: bigint;
}

function useSuggestions(): { list: Suggestion[]; pending: boolean } {
  const { richList } = useCapabilities();
  const rich = useRichList();
  const registry = useRegistry();
  const fleets = useFleets();
  const holders = rich.data?.pages[0]?.items ?? [];
  const balanceOf = (address: string) => zat(holders.find((h) => h.address === address)?.balance ?? 0);

  const landmark = (address: string, why: string): Suggestion => ({ address, why, weight: balanceOf(address) });
  const list: Suggestion[] = [
    landmark(APP_PAYMENT_ADDRESSES.at(-1)!.address, "Where apps on FluxOS pay"),
    landmark(DEV_FUND_ADDRESS, "Paid by every block"),
  ];
  const add = (address: string, why: string, weight: bigint) => {
    if (!list.some((item) => item.address === address)) list.push({ address, why, weight });
  };
  for (const holder of holders.slice(0, 7)) {
    add(
      holder.address,
      `Number ${holder.rank} on the rich list, ${formatFlux(holder.balance, { compact: true, decimals: 0 })} FLUX`,
      zat(holder.balance),
    );
  }
  const operators = [...fleets].sort(([, a], [, b]) => fleetSize(b) - fleetSize(a)).slice(0, 4);
  for (const [address, fleet] of operators) {
    add(address, `Runs ${plural(fleetSize(fleet), "FluxNode")}`, balanceOf(address));
  }
  return { list, pending: (richList && rich.isPending) || registry.isPending };
}

export function StartPage() {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const { list, pending } = useSuggestions();
  const indexMissing = useIndexMissing();
  const { graph } = useCapabilities();
  const open = (address: string, star?: string) =>
    void navigate({ to: "/constellation/$address", params: { address }, search: { star } });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Two that were pasted together can have lost what was between them.
    const [address, other] = [...text.matchAll(/t[13]\w{33}/g)].map(([one]) => one).filter(transparentKind);
    if (address) open(address, other);
    else if (isShieldedAddress(text.trim())) setProblem("Shielded addresses are private, so there is nothing to map.");
    else if (text.trim()) setProblem("That is not a Flux address. They start with t1 or t3.");
  };

  return (
    <div className={cx(s.page, s.start)}>
      <SkyView list={list} onOpen={indexMissing ? null : open} />
      <div className={s.startScrim} aria-hidden="true" />
      <div className={s.startText}>
        <p className={s.caption}>Constellation</p>
        <h1 className={s.startTitle}>Follow the money</h1>
        <p className={s.startLede}>
          Every address is a star. Start from one and trace, hop by hop, where its FLUX came from and where it went.
        </p>
        {indexMissing ? (
          <div className={s.startMissing}>
            <NeedsIndex what="The constellation" />
          </div>
        ) : (
          <>
            <form className={s.startForm} onSubmit={submit}>
              <input
                className={cx("mono", s.startInput)}
                aria-label="Address to start from"
                aria-invalid={problem !== null}
                aria-describedby={problem ? "start-problem" : undefined}
                placeholder="t1 or t3 address"
                spellCheck={false}
                autoComplete="off"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setProblem(null);
                }}
              />
              <button type="submit" className={s.startGo} aria-label="Map this address">
                <ArrowRight size={20} />
              </button>
            </form>
            {problem ? (
              <p id="start-problem" className={cx(s.startHint, s.problem)} role="alert">
                {problem}
              </p>
            ) : (
              graph && <p className={s.startHint}>Enter two addresses to see how they are connected.</p>
            )}
            <h2 className={cx(s.caption, s.startCaption)}>Good places to start</h2>
            <ol className={s.catalogue}>
              {list.map(({ address, why }) => (
                <li key={address}>
                  <Link to="/constellation/$address" params={{ address }}>
                    <span className={cx(!addressLabel(address) && "mono", s.catalogueName)}>
                      {addressLabel(address) ?? shortAddress(address)}
                    </span>
                    <span className={s.catalogueWhy}>{why}</span>
                  </Link>
                </li>
              ))}
              {pending &&
                [0, 1, 2].map((i) => (
                  <li key={i} className={s.cataloguePending}>
                    <Skeleton width="60%" />
                  </li>
                ))}
            </ol>
          </>
        )}
      </div>
    </div>
  );
}

/** The suggestions as stars, to the right of the text. Each opens its map. */
function SkyView({ list, onOpen }: { list: Suggestion[]; onOpen: ((address: string) => void) | null }) {
  const host = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const reduced = useReducedMotion();
  const wide = useMediaQuery("(min-width: 960px)");
  const onScreen = useOnScreen(host, "0px");
  const visible = useDocumentVisible();
  const fleets = useFleets();
  const opened = useEffectEvent((address: string) => onOpen?.(address));
  const initial = useRef(reduced);

  useEffect(() => {
    if (!host.current) return;
    let created: Stage;
    try {
      created = new Stage(host.current, {
        still: initial.current,
        movable: false,
        onSelect: (target) => target?.type === "star" && opened(target.id),
      });
    } catch {
      // Without WebGL2 the page still works: the list says everything the sky does.
      return;
    }
    setStage(created);
    return () => {
      created.dispose();
      setStage(null);
    };
  }, []);

  const stars: SkyStar[] = list.map(({ address, weight }) => ({
    address,
    flux: fluxNumber(weight) + 1,
    value: weight,
  }));
  const key = stars.map((star) => `${star.address}${star.flux}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the stars.
  useEffect(() => {
    stage?.show(skySnapshot(stars, fleets));
  }, [stage, key, fleets]);

  useEffect(() => {
    if (!stage) return;
    const { clientWidth, clientHeight } = host.current!;
    stage.setInsets(
      wide
        ? { top: 60, bottom: 60, right: 60, left: Math.min(680, clientWidth * 0.48) }
        : { top: 20, bottom: clientHeight * 0.62, left: 10, right: 10 },
    );
  }, [stage, wide]);
  useEffect(() => stage?.setStill(reduced), [stage, reduced]);
  useEffect(() => stage?.setPaused(!onScreen || !visible), [stage, onScreen, visible]);

  return <div ref={host} className={cx(s.startSky, !onOpen && s.skyIdle)} aria-hidden="true" />;
}
