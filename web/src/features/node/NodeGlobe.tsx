/** The globe turned to one node, with the rest of the network dimmed behind it. */
import { useEffect, useRef, useState } from "react";
import { hostOf, useLocations } from "@/app/locations";
import { useRegistry } from "@/app/queries";
import type { GlobeHandle, GlobeNode } from "@/globe/types";
import { useDocumentVisible, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { useSettings } from "@/lib/settings";
import s from "./node.module.css";

export function NodeGlobe({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [globe, setGlobe] = useState<GlobeHandle | null>(null);
  const [failed, setFailed] = useState(false);
  const registry = useRegistry();
  const locations = useLocations();
  const reducedMotion = useReducedMotion();
  const quality = useSettings((state) => state.globeQuality);
  const onScreen = useOnScreen(host, "0px");
  const documentVisible = useDocumentVisible();
  const initial = useRef({ quality, reducedMotion });

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let cancelled = false;
    let handle: GlobeHandle | null = null;
    const canvas = document.createElement("canvas");
    canvas.className = s.globeCanvas ?? "";
    canvas.setAttribute("aria-label", "Globe turned to this node's location");
    canvas.setAttribute("role", "img");
    container.appendChild(canvas);

    import("@/globe")
      .then(({ createGlobe }) =>
        createGlobe(canvas, {
          quality: initial.current.quality,
          reducedMotion: initial.current.reducedMotion,
          onFail: () => !cancelled && setFailed(true),
          interactive: false,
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

  useEffect(() => {
    const map = locations.data;
    if (!globe || !map || !registry.data) return;
    const nodes: GlobeNode[] = [];
    for (const node of registry.data.nodes) {
      const at = map.get(hostOf(node.ip));
      if (at) nodes.push({ id: node.collateral, lat: at.lat, lon: at.lon, tier: node.tier });
    }
    globe.setNodes(nodes);
    globe.setHighlight([id]);
    globe.focus({ id });
  }, [globe, registry.data, locations.data, id]);

  useEffect(() => {
    globe?.setOptions({ quality, reducedMotion });
  }, [globe, quality, reducedMotion]);

  useEffect(() => {
    globe?.setPaused(!onScreen || !documentVisible);
  }, [globe, onScreen, documentVisible]);

  return (
    <div ref={host} className={s.globe}>
      {failed && <p className="muted">This browser cannot draw the 3D globe.</p>}
    </div>
  );
}
