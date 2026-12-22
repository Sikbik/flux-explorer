/** The globe engine's front door. The app loads this module on demand and uses only the contract. */
import { Engine } from "./engine";
import { reviveContext } from "./graphics";
import { type Land, loadLand } from "./land";
import type { CreateGlobe, GlobeHandle } from "./types";

export type * from "./types";

/** One engine per canvas: the last one asked for, or its failure. */
const owners = new WeakMap<HTMLCanvasElement, Promise<Engine | null>>();

let landFile: Promise<Land | null> | null = null;

/** The land file, loaded once per page. Without it the globe still works, as an ocean world. */
function sharedLand(): Promise<Land | null> {
  landFile ??= loadLand(`${import.meta.env.BASE_URL}data/land.bin`).catch((error) => {
    console.warn("globe: no land data", error);
    landFile = null;
    return null;
  });
  return landFile;
}

/**
 * Builds a globe on a canvas and resolves once it can draw its first frame.
 *
 * Calls for the same canvas run one after another, and a new one replaces the engine before it: two
 * engines on one canvas would fight over its context. That makes a double mount (React's StrictMode)
 * safe even when both mounts share a canvas.
 */
export const createGlobe: CreateGlobe = (canvas, options = {}): Promise<GlobeHandle> => {
  // Asked for first, so that it downloads while the graphics device starts.
  const land = sharedLand();
  const before = owners.get(canvas) ?? Promise.resolve(null);
  const engine = before.then(async (previous) => {
    if (previous) {
      previous.dispose();
      await previous.released;
    }
    await reviveContext(canvas);
    return Engine.create(canvas, options, land);
  });
  owners.set(
    canvas,
    engine.catch(() => null),
  );
  return engine;
};
