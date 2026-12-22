/** The network on a globe, with some nodes lit and the rest dimmed behind them. */
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRegistry } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import type { GlobeHandle, GlobeNode } from "@/globe/types";
import { useDocumentVisible, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { useSettings } from "@/lib/settings";
import { cx, HexMark, shorten, tierColor } from "@/ui/primitives";
import { centreOf } from "./centre";
import s from "./globe.module.css";

export function NetworkGlobe({
  ids,
  subject,
  label,
  interactive = false,
  className,
}: {
  /** collateral outpoints of the nodes to light */
  ids: readonly string[];
  /** what is being shown; the camera turns to it once, and again only when it changes */
  subject: string;
  label: string;
  /** drag to turn, hover for a node's details, click through to it */
  interactive?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [globe, setGlobe] = useState<GlobeHandle | null>(null);
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const registry = useRegistry();
  const locations = useLocations();
  const reducedMotion = useReducedMotion();
  const quality = useSettings((state) => state.globeQuality);
  const onScreen = useOnScreen(host, "0px");
  const documentVisible = useDocumentVisible();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const initial = useRef({ quality, reducedMotion, interactive, label });

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let cancelled = false;
    let handle: GlobeHandle | null = null;
    const canvas = document.createElement("canvas");
    canvas.className = s.canvas ?? "";
    canvas.setAttribute("aria-label", initial.current.label);
    canvas.setAttribute("role", initial.current.interactive ? "application" : "img");
    if (initial.current.interactive) canvas.tabIndex = 0;
    container.appendChild(canvas);

    import("@/globe")
      .then(({ createGlobe }) =>
        createGlobe(canvas, {
          quality: initial.current.quality,
          reducedMotion: initial.current.reducedMotion,
          onFail: () => !cancelled && setFailed(true),
          interactive: initial.current.interactive,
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
        console.warn("globe unavailable", error);
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      handle?.dispose();
      setGlobe(null);
      canvas.remove();
    };
  }, []);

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

  useEffect(() => {
    globe?.setHighlight([...ids]);
  }, [globe, ids]);

  const framed = useRef<{ globe: GlobeHandle; subject: string } | null>(null);
  useEffect(() => {
    if (!globe || (framed.current?.globe === globe && framed.current.subject === subject)) return;
    const wanted = new Set(ids);
    const lit = nodes.filter((node) => wanted.has(node.id));
    if (lit.length === 0) return;
    framed.current = { globe, subject };
    const view = lit.length === 1 ? { id: lit[0]!.id } : centreOf(lit);
    if (view) globe.focus(view);
  }, [globe, nodes, ids, subject]);

  useEffect(() => {
    globe?.setOptions({ quality, reducedMotion });
  }, [globe, quality, reducedMotion]);

  useEffect(() => {
    globe?.setPaused(!onScreen || !documentVisible);
  }, [globe, onScreen, documentVisible]);

  const hovered = hover ? registry.data?.nodes.find((n) => n.collateral === hover.id) : undefined;
  const place = hovered ? placeName(locations.data?.get(hostOf(hovered.ip))) : null;

  return (
    <div ref={host} className={cx(s.globe, className)}>
      {failed && <p className={cx(s.failed, "muted")}>This browser cannot draw the 3D globe.</p>}
      {hover && hovered && (
        <div
          className={s.tip}
          data-side={hover.x > (host.current?.clientWidth ?? 0) / 2 ? "left" : "right"}
          style={{ left: hover.x, top: hover.y }}
        >
          <span className={s.tipHead}>
            <HexMark color={tierColor(hovered.tier)} />
            {TIER_INFO[hovered.tier].name} node
          </span>
          <span className="mono">{hovered.ip || shorten(hovered.collateral)}</span>
          {place && <span className="muted">{place}</span>}
        </div>
      )}
    </div>
  );
}
