/** The globe lab (labs/globe.html): the engine alone, with a fixture network and buttons for events. */
import type { Engine } from "./engine";
import { blockMaker, fixtureNetwork } from "./fixture";
import { createGlobe } from "./index";
import type { GlobeBlockEvent, GlobeHandle, GlobeNode, GlobeOptions, GlobeQuality } from "./types";

const query = new URLSearchParams(location.search);
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const frame = find<HTMLElement>("#frame");
const readout = find<HTMLElement>("#readout");
const tip = find<HTMLElement>("#tip");

const nodes: GlobeNode[] = fixtureNetwork();
const makeBlock = blockMaker(nodes);
const byId = new Map(nodes.map((n) => [n.id, n]));
/** The first node placed at some coordinates, for repeatable scenes. */
const nodeAt = (lat: number, lon: number, tier?: GlobeNode["tier"]) =>
  nodes.find((n) => n.lat === lat && n.lon === lon && (!tier || n.tier === tier))!;

let canvas: HTMLCanvasElement;
let globe: GlobeHandle | null = null;
/** What the engine reported, for checks from the console or a test. */
const seen = { frames: 0, hovers: [] as (string | null)[], selected: undefined as string | null | undefined };

const options: GlobeOptions = {
  quality: (query.get("quality") as GlobeQuality | null) ?? "auto",
  reducedMotion: query.has("still"),
  interactive: !query.has("passive"),
  backend: query.get("backend") === "webgl2" ? "webgl2" : "auto",
  feather: Number(query.get("feather") ?? 0),
  profile: query.has("profile"),
  onFrame: () => {
    seen.frames++;
  },
  onHover: (id, x, y) => {
    seen.hovers.push(id);
    tip.hidden = id === null;
    if (id === null) return;
    const node = byId.get(id)!;
    tip.textContent = `${node.tier}  ${id.slice(0, 10)}`;
    tip.style.transform = `translate(${x + 16}px, ${y - 12}px)`;
  },
  onSelect: (id) => {
    seen.selected = id;
    if (id) globe?.focus({ id });
  },
};

async function mount(): Promise<void> {
  globe?.dispose();
  globe = null;
  canvas?.remove();
  canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  frame.prepend(canvas);
  const started = performance.now();
  globe = await createGlobe(canvas, options);
  console.info(`globe ready in ${Math.round(performance.now() - started)} ms on ${globe.backend}`);
  if (!query.has("empty")) globe.setNodes(nodes);
  Object.assign(window, { lab });
}

/** A block between chosen cities, so screenshots can be compared. */
function scene(name: string): GlobeBlockEvent {
  const event = makeBlock(0);
  const pay = (c: [number, number], n: [number, number], s: [number, number]): GlobeBlockEvent["payees"] => [
    { tier: "cumulus", id: nodeAt(...c, "cumulus").id },
    { tier: "nimbus", id: nodeAt(...n, "nimbus").id },
    { tier: "stratus", id: nodeAt(...s, "stratus").id },
  ];
  if (name === "europe") {
    event.producer = nodeAt(50.11, 8.68).id;
    event.payees = pay([40.42, -3.7], [60.17, 24.94], [39.04, -77.49]);
  } else if (name === "atlantic") {
    event.producer = nodeAt(39.04, -77.49).id;
    event.payees = pay([51.51, -0.13], [32.78, -96.8], [60.17, 24.94]);
  } else if (name === "far") {
    event.producer = nodeAt(60.17, 24.94).id;
    event.payees = pay([-33.87, 151.21], [34.05, -118.24], [1.35, 103.82]);
  } else if (name === "start") {
    event.starts = [nodeAt(48.86, 2.35).id, nodeAt(52.23, 21.01).id];
  }
  return event;
}

const lab = {
  seen,
  options,
  createGlobe,
  get globe() {
    return globe;
  },
  get canvas() {
    return canvas;
  },
  nodes,
  nodeAt,
  mount,
  makeBlock,
  scene: (name: string) => globe?.emitBlock(scene(name)),
  /** plays a scene and freezes it `ms` milliseconds in */
  async at(name: string, ms: number) {
    globe?.setPaused(false);
    globe?.emitBlock(scene(name));
    await new Promise((resolve) => setTimeout(resolve, ms));
    globe?.setPaused(true);
  },
  async advance(ms: number) {
    globe?.setPaused(false);
    await new Promise((resolve) => setTimeout(resolve, ms));
    globe?.setPaused(true);
  },
  /** two overlapping mounts on one canvas, like StrictMode with a shared element */
  async doubleMount() {
    globe?.dispose();
    const first = createGlobe(canvas, options);
    const second = createGlobe(canvas, options);
    const early = await first;
    early.dispose();
    globe = await second;
    globe.setNodes(nodes);
    return globe.backend;
  },
  loseContext() {
    const gl = globe?.backend === "webgl2" ? canvas.getContext("webgl2") : null;
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (extension) {
      extension.loseContext();
      setTimeout(() => extension.restoreContext(), 300);
    } else {
      (globe as Engine | null)?.recover();
    }
  },
};
export type Lab = typeof lab;

const SIZES: Record<string, [string, string]> = {
  full: ["100%", "100%"],
  hero: ["1440px", "800px"],
  panel: ["480px", "360px"],
  phone: ["390px", "520px"],
};
const resize = (name: string) => {
  const [width, height] = SIZES[name] ?? SIZES.full!;
  frame.style.width = width;
  frame.style.height = height;
};
resize(query.get("size") ?? "full");
if (query.has("bare")) document.body.classList.add("bare");

const actions: Record<string, () => void> = {
  block: () => globe?.emitBlock(makeBlock()),
  europe: () => lab.scene("europe"),
  atlantic: () => lab.scene("atlantic"),
  far: () => lab.scene("far"),
  start: () => lab.scene("start"),
  burst: () => {
    for (let n = 0; n < 4; n++) globe?.emitBlock(makeBlock());
  },
  node: () => globe?.focus({ id: nodes[Math.floor(Math.random() * nodes.length)]!.id }),
  helsinki: () => globe?.focus({ id: nodeAt(60.17, 24.94, "stratus").id }),
  rest: () => globe?.focus(null),
  highlight: () => globe?.setHighlight(nodes.filter((_, n) => n % 97 === 0).map((n) => n.id)),
  clear: () => globe?.setHighlight(null),
  remount: () => void mount(),
  lose: () => lab.loseContext(),
};
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-do]")) {
  button.addEventListener("click", () => actions[button.dataset.do!]?.());
}
find<HTMLInputElement>("#still").addEventListener("change", (e) =>
  globe?.setOptions({ reducedMotion: (e.target as HTMLInputElement).checked }),
);
find<HTMLInputElement>("#paused").addEventListener("change", (e) =>
  globe?.setPaused((e.target as HTMLInputElement).checked),
);
find<HTMLSelectElement>("#quality").addEventListener("change", (e) =>
  globe?.setOptions({ quality: (e.target as HTMLSelectElement).value as GlobeQuality }),
);
find<HTMLSelectElement>("#size").addEventListener("change", (e) => resize((e.target as HTMLSelectElement).value));
find<HTMLSelectElement>("#backend").addEventListener("change", (e) => {
  query.set("backend", (e.target as HTMLSelectElement).value);
  location.search = query.toString();
});
find<HTMLSelectElement>("#backend").value = options.backend ?? "auto";
find<HTMLInputElement>("#still").checked = options.reducedMotion ?? false;

let beat = query.has("quiet") ? 0 : 30;
find<HTMLInputElement>("#beat").checked = beat > 0;
find<HTMLInputElement>("#beat").addEventListener("change", (e) => {
  beat = (e.target as HTMLInputElement).checked ? 30 : 0;
});
let sinceBlock = 24;
setInterval(() => {
  if (globe) {
    const s = globe.stats();
    const gpu = s.gpu === null ? "" : `  gpu ${s.gpu.toFixed(2)} ms`;
    readout.textContent =
      `${globe.backend}  ${s.quality}  x${s.pixelRatio.toFixed(2)}\n` +
      `${s.fps} fps  cpu ${s.cpu.toFixed(2)} ms${gpu}\n` +
      `${s.drawCalls} draws  ${(s.triangles / 1000).toFixed(0)}k triangles\n` +
      `${s.nodes} nodes  ${s.sites} places`;
  }
  if (beat > 0 && ++sinceBlock >= beat) {
    sinceBlock = 0;
    globe?.emitBlock(makeBlock());
  }
}, 1000);

void mount();
