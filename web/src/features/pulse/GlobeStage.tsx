/** Hosts the lazy-loaded globe engine and feeds it the network and each new block. */
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { type BlockEvent, useBlockEvents, useLive } from "@/app/live";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRegistry } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import type { Tier } from "@/data/contract";
import type { GlobeBlockEvent, GlobeHandle, GlobeNode, GlobeQuality } from "@/globe/types";
import { useDocumentVisible, useMediaQuery, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { useSettings } from "@/lib/settings";
import { HexMark, shorten, tierColor } from "@/ui/primitives";
import s from "./pulse.module.css";

/** Without its file, which an update of the site may have taken away, there is no picture. The page can do without. */
const GlobePicture = lazy(() => import("./GlobePicture").catch(() => ({ default: () => <></> })));

const TIER_ROLES = new Set(["cumulus", "nimbus", "stratus"]);

function toGlobeEvent(event: BlockEvent): GlobeBlockEvent {
  return {
    height: event.block.height,
    producer: event.block.producer?.collateral,
    payees: event.block.payouts
      .filter((p) => TIER_ROLES.has(p.role) && p.node)
      .map((p) => ({ tier: p.role as Tier, id: p.node!.collateral })),
    confirms: event.confirms.map((n) => n.collateral),
    starts: event.starts.map((n) => n.collateral),
  };
}

export function GlobeStage() {
  const host = useRef<HTMLDivElement>(null);
  const [globe, setGlobe] = useState<GlobeHandle | null>(null);
  /** the quality at which 3D didn't work here; another one gets a try of its own */
  const [failedAt, setFailedAt] = useState<GlobeQuality | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const registry = useRegistry();
  const locations = useLocations();
  const reducedMotion = useReducedMotion();
  const quality = useSettings((state) => state.globeQuality);
  const onScreen = useOnScreen(host, "0px");
  const documentVisible = useDocumentVisible();
  const latest = useLive((state) => state.latest);
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const wanted = useRef({ quality, reducedMotion });
  wanted.current = { quality, reducedMotion };
  const failed = failedAt === quality;

  useEffect(() => {
    const container = host.current;
    if (!container || failed) return;
    const fail = () => !cancelled && setFailedAt(wanted.current.quality);
    let cancelled = false;
    let handle: GlobeHandle | null = null;
    // A fresh canvas for every engine: a canvas cannot change graphics context once it has one.
    const canvas = document.createElement("canvas");
    canvas.className = s.globeCanvas ?? "";
    canvas.setAttribute(
      "aria-label",
      "Globe showing where FluxNodes are, with each new block's payments. Arrow keys turn it.",
    );
    canvas.setAttribute("role", "application");
    canvas.tabIndex = 0;
    container.appendChild(canvas);

    import("@/globe")
      .then(({ createGlobe }) =>
        createGlobe(canvas, {
          ...wanted.current,
          onFail: fail,
          interactive: true,
          onHover: (id, x, y) => setHover(id ? { id, x, y } : null),
          onSelect: (id) => {
            if (id) void navigateRef.current({ to: "/node/$collateral", params: { collateral: id } });
          },
        }),
      )
      .then((created) => {
        if (cancelled) created.dispose();
        else {
          handle = created;
          setGlobe(created);
        }
      })
      .catch((error) => {
        console.warn("no 3D globe here, so a picture of it:", error);
        fail();
      });

    return () => {
      cancelled = true;
      handle?.dispose();
      setGlobe(null);
      setHover(null);
      canvas.remove();
    };
  }, [failed]);

  const nodes: GlobeNode[] = useMemo(() => {
    const map = locations.data;
    if (!map || !registry.data) return [];
    const out: GlobeNode[] = [];
    for (const node of registry.data.nodes) {
      const at = map.get(hostOf(node.ip));
      if (at) out.push({ id: node.collateral, lat: at.lat, lon: at.lon, tier: node.tier });
    }
    return out;
  }, [registry.data, locations.data]);

  useEffect(() => {
    if (globe && nodes.length > 0) globe.setNodes(nodes);
  }, [globe, nodes]);

  // The planet sits between the headline and the block list, further over where there is room.
  const roomy = useMediaQuery("(min-width: 1560px)");
  const wide = useMediaQuery("(min-width: 1241px)");
  const left = roomy ? 110 : wide ? 40 : 0;
  useEffect(() => {
    globe?.setOptions({ quality, reducedMotion, inset: { left } });
  }, [globe, quality, reducedMotion, left]);

  useEffect(() => {
    globe?.setPaused(!onScreen || !documentVisible);
  }, [globe, onScreen, documentVisible]);

  useBlockEvents((event) => globe?.emitBlock(toGlobeEvent(event)));

  // Show the newest block once as soon as the globe and the nodes are ready.
  const primed = useRef<GlobeHandle | null>(null);
  useEffect(() => {
    if (globe && nodes.length > 0 && latest && primed.current !== globe) {
      primed.current = globe;
      globe.emitBlock(toGlobeEvent(latest));
    }
  }, [globe, nodes, latest]);

  const hovered = hover ? registry.data?.nodes.find((n) => n.collateral === hover.id) : undefined;
  const hoveredPlace = hovered ? placeName(locations.data?.get(hostOf(hovered.ip))) : null;

  return (
    <div className={s.globeLayer}>
      <div ref={host} className={s.globeHost} />
      {!globe && !failed && <div className={s.globeLoading} aria-hidden="true" />}
      {failed && (
        <Suspense>
          <GlobePicture nodes={nodes} left={left} />
        </Suspense>
      )}
      {hover && hovered && (
        <div className={s.globeTip} style={{ left: hover.x, top: hover.y }}>
          <span className={s.tipHead}>
            <HexMark color={tierColor(hovered.tier)} />
            {TIER_INFO[hovered.tier].name} node
          </span>
          <span className="mono">{hovered.ip || shorten(hovered.collateral)}</span>
          {hoveredPlace && <span className="muted">{hoveredPlace}</span>}
        </div>
      )}
    </div>
  );
}
