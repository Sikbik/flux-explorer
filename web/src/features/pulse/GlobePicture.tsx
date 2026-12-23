/** The globe as a still picture, for a browser that can't draw it in 3D or would hold up the page with it. */
import { useEffect, useMemo, useRef, useState } from "react";
import { type BlockEvent, useLive } from "@/app/live";
import { type Land, sharedLand } from "@/globe/land";
import { BLUES, drawPicture, type PictureColors } from "@/globe/picture";
import { layoutNodes } from "@/globe/sites";
import type { GlobeNode } from "@/globe/types";
import { useElementSize } from "@/lib/hooks";
import s from "./pulse.module.css";

/** The nodes of a block, ringed: white for the one that made it, and its tier's colour for each that it paid. */
function marksOf(event: BlockEvent | null) {
  const { payouts = [], producer } = event?.block ?? {};
  return [
    ...payouts.flatMap((p) => (p.node ? [{ id: p.node.collateral, tier: p.node.tier }] : [])),
    ...(producer ? [{ id: producer.collateral, tier: null }] : []),
  ];
}

export default function GlobePicture({ nodes, left }: { nodes: GlobeNode[]; left: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = useElementSize(canvas);
  const [land, setLand] = useState<Land | null>(null);
  const latest = useLive((state) => state.latest);
  const layout = useMemo(() => layoutNodes(nodes), [nodes]);

  useEffect(() => {
    let gone = false;
    void sharedLand().then((loaded) => !gone && setLand(loaded));
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx || width === 0 || height === 0) return;
    const style = getComputedStyle(element);
    const token = (name: string) => style.getPropertyValue(name).trim();
    const colors: PictureColors = {
      blue: Object.fromEntries(BLUES.map((step) => [step, token(`--accent-${step}`)])) as PictureColors["blue"],
      tiers: [token("--tier-cumulus"), token("--tier-nimbus"), token("--tier-stratus")],
    };
    const dense = Math.min(2, devicePixelRatio || 1);
    element.width = Math.round(width * dense);
    element.height = Math.round(height * dense);
    ctx.scale(dense, dense);
    const marks = marksOf(latest).map(({ id, tier }) => ({ id, color: tier ? token(`--tier-${tier}`) : "white" }));
    drawPicture(ctx, { width, height, left, land, layout, marks, colors });
  }, [width, height, left, land, layout, latest]);

  return (
    <canvas
      ref={canvas}
      className={s.globeCanvas}
      role="img"
      aria-label="Globe showing where FluxNodes are. Rings mark the ones that the newest block paid."
    />
  );
}
