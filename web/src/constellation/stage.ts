/**
 * The map on screen: a WebGL canvas for the sky, stars and flows, a second canvas for text, and one
 * frame loop that moves everything, answers the pointer and runs the replay. It draws only while
 * something changes or money is streaming, and never while hidden.
 */

import { type Arrival, Arrivals } from "./arrivals";
import { type Box, Camera, type Insets, type View } from "./camera";
import { drawFrame, type FrameMarks } from "./frame";
import { bodyScale, type Frame, Renderer, RING_FLOATS } from "./gl/renderer";
import { attachInput } from "./input";
import { Labels, type Rect } from "./labels";
import type { Point } from "./layout";
import { DOTS, FRAME, footprint } from "./look";
import { type Palette, type Rgb, readPalette } from "./palette";
import { Replay, type ReplayStatus } from "./replay";
import { Comets, type FlowActor, Scene, type StarActor, same, type Target } from "./scene";
import { largestFlow, type Snapshot } from "./session";
import { trailOf } from "./structure";

export interface StageEvents {
  /** the pointer is on a star or a flow, or on nothing; coordinates in CSS pixels */
  onHover?: (target: Target | null, at: Point) => void;
  onSelect?: (target: Target | null) => void;
  /** a double click: open this star */
  onOpen?: (id: string) => void;
  /** every frame of a running replay, and whenever it stops or jumps */
  onReplay?: (status: ReplayStatus | null) => void;
}

export interface StageOptions extends StageEvents {
  /** hover and click; off for a small preview */
  interactive?: boolean;
  /** drag, wheel and pinch move the view; off where the page itself scrolls */
  movable?: boolean;
  still?: boolean;
  insets?: Insets;
  /** most labels at a time */
  labels?: number;
  /** graduated rules along the top and right edges */
  frame?: boolean;
}

/** Drawing never drops below this many pixels per CSS pixel. Text always stays sharp. */
const BLURRIEST = 0.6;
/** Seconds a finished replay stays before the map goes back to normal. */
const LINGER = 2.4;
const WAVE_SPEED = 430;
const WAVE_LIFE = 2.4;
/**
 * Milliseconds the pointer has to stay on something before the rest of the map steps back. On a map with hundreds
 * of stars it is always on its way across one, and that should not make the map flicker.
 */
const INTENT = { star: 45, link: 120, nothing: 110 };
/** How many stars under text are as bad as a map of no size at all. */
const SMALLER = 40;
/** As many of them count for one that is highlighted: that is what somebody wants to see. */
const LIT = 12;
/** And how many pixels the map may move aside to free one, so it does not sway while it grows. */
const ASTRAY = 30;
/** CSS pixels a chosen star keeps from the edge of the view, for its label. */
const ROOM = 48;
/** What it keeps when it has to make way for text, and where it can go: down and to the right first. */
const EDGE = 20;
const ASIDE = [
  [0, 1],
  [1, 0],
  [1, 1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [1, -1],
  [-1, -1],
] as const;
/** Pieces of a flow's curve when looking for the one under the pointer. */
const PIECES = 14;
const NO_INSETS: Insets = { top: 24, right: 24, bottom: 24, left: 24 };

export interface Picture {
  canvas: HTMLCanvasElement;
  /** size in CSS pixels, and canvas pixels per CSS pixel */
  width: number;
  height: number;
  scale: number;
}

/** What the ring shader can draw around a star. */
const Shape = { ellipse: 0, hexagon: 1, corners: 2, dial: 3, dots: 4 } as const;
type Shape = (typeof Shape)[keyof typeof Shape];

interface Wave {
  x: number;
  y: number;
  age: number;
  strength: number;
}

export class Stage {
  readonly camera = new Camera();
  readonly scene: Scene;
  readonly palette: Palette;
  private readonly host: HTMLElement;
  private readonly sky: HTMLCanvasElement;
  private readonly text: HTMLCanvasElement;
  private readonly ink: CanvasRenderingContext2D;
  private readonly renderer: Renderer;
  private readonly labels: Labels;
  private readonly comets = new Comets();
  private readonly events: StageEvents;
  private readonly labelLimit: number;
  private readonly framed: boolean;
  private readonly movable: boolean;
  /** right edge of the chart, easing towards the panel beside it */
  private edge = 0;
  private taken: readonly Rect[] = [];
  /** the view shows the whole map, whatever its size */
  private follows = true;
  private readonly detachInput: () => void;
  private readonly resizing: ResizeObserver;
  private rings = new Float32Array(RING_FLOATS * 64);
  private ringCount = 0;
  private readonly waves: Wave[] = [];
  private readonly waveTable = new Float32Array(16);
  /** the frame handed to the renderer */
  private readonly shot: Frame;
  private replay: Replay | null = null;
  /** payments that were made just now */
  private readonly arrivals = new Arrivals();
  /** seconds since the replay played to its end; null while it has not */
  private ended: number | null = null;
  private frame = 0;
  private last = 0;
  private time = 0;
  private dpr = 1;
  /** share of the full resolution, lowered when frames take too long */
  private sharpness = 1;
  private slowFrames = 0;
  /** long waits between frames, one after the other */
  private gaps = 0;
  private paused = false;
  /** nothing moves by itself: because the page asks for it, or because drawing would hold it up */
  private still: boolean;
  private asked: boolean;
  /** drawing takes so long that the map is blurred while something moves, and sharp again where it stops */
  private slow: boolean;
  private stirred = true;
  /** where the view was when the text was last drawn */
  private readonly drawn = { x: 0, y: 0, zoom: 0, edge: 0 };
  private selectedFor = 0;
  /** what the pointer is on, before that counts */
  private pointed: Target | null = null;
  private intent: ReturnType<typeof setTimeout> | undefined;
  /** what the last click was on */
  private clicked: Target | null = null;
  private ambient = 0;
  private fitted = false;
  private disposed = false;

  constructor(host: HTMLElement, options: StageOptions = {}) {
    this.host = host;
    this.events = options;
    this.asked = options.still ?? false;
    this.still = this.asked;
    this.labelLimit = options.labels ?? 64;
    this.framed = options.frame ?? false;
    this.palette = readPalette(host);
    this.scene = new Scene(this.palette);
    this.labels = new Labels(this.palette);
    this.camera.insets = options.insets ?? NO_INSETS;

    this.sky = document.createElement("canvas");
    this.text = document.createElement("canvas");
    for (const canvas of [this.sky, this.text]) {
      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
      canvas.setAttribute("aria-hidden", "true");
    }
    this.text.style.pointerEvents = "none";
    this.renderer = new Renderer(this.sky, this.palette);
    this.slow = this.renderer.onProcessor;
    this.ink = this.text.getContext("2d")!;
    host.append(this.sky, this.text);

    this.scene.onRows = (moons, moonCount, streams, streamCount) => {
      this.renderer.setMoons(moons, moonCount);
      this.renderer.setStreams(streams, streamCount);
    };
    const { starTable, flowTable, orbitTable } = this.scene;
    this.shot = {
      width: 1,
      height: 1,
      dpr: 1,
      camera: this.camera,
      time: 0,
      stars: starTable,
      starCount: 0,
      flows: flowTable,
      flowCount: 0,
      version: 0,
      since: 0,
      orbits: orbitTable,
      orbitCount: 0,
      comets: this.comets.table,
      cometCount: 0,
      rings: this.rings,
      ringCount: 0,
      waves: this.waveTable,
      heart: { x: 0, y: 0 },
      ambient: 0,
      arrows: 0,
      lattice: 0.11,
      still: this.still,
    };
    this.setStill(this.asked);
    this.movable = options.movable ?? true;
    this.detachInput = options.interactive === false ? () => {} : attachInput(this.sky, this, this.movable);
    this.resizing = new ResizeObserver(() => this.resize());
    this.resizing.observe(host);
    this.resize();
    // A canvas does not wait for fonts, and text measured in a fallback font would sit wrong.
    const { fonts } = this.palette;
    const remeasure = () => {
      if (this.disposed) return;
      this.labels.remeasure();
      this.wake();
    };
    for (const font of [`500 11px ${fonts.mono}`, `650 12px ${fonts.display}`, `400 11px ${fonts.body}`]) {
      void document.fonts?.load(font).then(remeasure, () => {});
    }
    void document.fonts?.ready.then(remeasure);
  }

  /** Shows a new state of the map. */
  show(snapshot: Snapshot): void {
    const before = this.scene.snapshot;
    if (before === snapshot || this.disposed) return;
    // A running replay belongs to the map it started from.
    if (this.replay && (before?.structure !== snapshot.structure || before.weights !== snapshot.weights)) {
      this.stopReplay();
    }
    const arrivals = this.scene.apply(snapshot);
    if (before?.selection !== snapshot.selection) this.selectedFor = 0;
    if (before && snapshot.news && before.news !== snapshot.news) this.announce(snapshot);
    this.labels.refresh();

    const placesChanged = before?.layout !== snapshot.layout;
    const recentred = before !== null && before.focus !== snapshot.focus;
    const isNew = new Set(arrivals);
    if (arrivals.length > 0) this.welcome(arrivals);
    if (recentred) {
      const focus = this.scene.focus;
      this.camera.held = false;
      if (focus) this.camera.flyTo(focus.to, Math.max(this.camera.zoom, 0.8), 1.1);
    } else if (placesChanged) {
      if (!this.camera.held) {
        if (this.follows || !this.fitted) this.fit(this.fitted ? 1.25 : 0);
        else if (snapshot.selection?.type === "star") this.nudge(snapshot.selection.id);
      } else {
        // Someone who holds the view follows what they opened, not the walk.
        const { selection, structure } = snapshot;
        const chosen = selection?.type === "star" ? structure.stars[structure.indexOf.get(selection.id) ?? -1] : null;
        const own = chosen?.hub
          ? this.scene.bounds((actor) => isNew.has(actor) && actor.star.home === chosen.id)
          : null;
        if (own) this.camera.reveal(own, { seconds: 1.1, keep: true });
      }
    }
    this.wake();
  }

  /** Sends a comet along for every payment that was made just now. */
  private announce({ news, structure, whole }: Snapshot): void {
    if (this.still || this.replay || this.paused) return;
    const most = largestFlow(structure, whole);
    this.arrivals.launch(
      news!.payments.flatMap(({ from, to, value, flux }): Arrival[] => {
        const flow = this.scene.flows.get(`${from}>${to}`);
        return flow ? [{ flow, value, share: Math.min(1, flux / Math.max(most, 1e-9)) }] : [];
      }),
    );
  }

  /** The stars that just arrived send a wave out from where they came from. */
  private welcome(arrivals: StarActor[]): void {
    const homes = new Set(arrivals.map((actor) => actor.star.home).filter((id) => id !== null));
    for (const id of homes) {
      const home = this.scene.stars.get(id);
      if (home && arrivals.length > 2) {
        this.ripple(home.to, 1);
        home.flash = 1;
      }
    }
  }

  private ripple(at: Point, strength: number): void {
    if (this.still) return;
    if (this.waves.length >= 4) this.waves.shift();
    this.waves.push({ x: at.x, y: at.y, age: 0, strength });
  }

  /**
   * Says which parts of the canvas panels cover. The view shows the whole map in what is left, unless it was moved
   * by hand or does not `follow`: then there is only room for a chosen star and its trail.
   */
  setInsets(insets: Insets, follow = true): void {
    this.follows = follow;
    const before = this.camera.insets;
    const moved = (["top", "right", "bottom", "left"] as const).some(
      (side) => Math.abs(before[side] - insets[side]) > 3,
    );
    this.camera.insets = insets;
    if (moved && follow && !this.camera.held && this.fitted) this.fit(0.6);
    this.wake();
  }

  /** Areas labels keep out of, CSS pixels, and stars too if there is room. */
  setTaken(taken: readonly Rect[]): void {
    const before = this.taken;
    const near = (a: Rect, b: Rect) =>
      Math.abs(a.x0 - b.x0) + Math.abs(a.y0 - b.y0) + Math.abs(a.x1 - b.x1) + Math.abs(a.y1 - b.y1) < 12;
    const moved = taken.length !== before.length || taken.some((rect, i) => !near(rect, before[i]!));
    this.taken = taken;
    if (moved && this.follows && !this.camera.held && this.fitted) this.fit(0.6);
    this.labels.refresh();
    this.wake();
  }

  /** Where the chart ends: at the edge of the canvas, or short of a panel on the right. */
  private get chartEdge(): number {
    const { width, insets } = this.camera;
    return insets.right > 160 ? width - insets.right + 18 : width;
  }

  setStill(still: boolean): void {
    this.asked = still;
    this.still = still || this.slow;
    this.scene.still = this.still;
    this.camera.still = this.still;
    this.wake();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    } else this.wake();
  }

  /** Frames the whole map, and keeps doing so until the view is moved by hand. */
  fit(seconds = 0.9): void {
    const box = this.scene.bounds((actor) => !actor.quiet || this.scene.stars.size < 3, true);
    const before = this.fitted && !this.camera.held ? this.camera.heading : null;
    this.camera.held = false;
    if (!box) return;
    this.fitted = true;
    const view = this.clearView(box, before);
    // What somebody looks at has to be clear of text, even if the far end of the map then lies under a panel.
    const { selection } = this.scene.snapshot ?? {};
    const chosen = selection?.type === "star" ? this.trailFrom(selection.id) : [];
    this.camera.fly(this.stepAside(chosen, view) ?? view, this.still ? 0 : seconds);
    this.labels.refresh();
    this.wake();
  }

  /**
   * The view of a box that has the fewest stars under text, without making it much smaller for a few of them, or
   * moving the centre far from where it was before.
   */
  private clearView(box: Box, before: View | null): View {
    const first = this.camera.viewOf(box);
    const { x, y } = this.scene.focus?.to ?? first;
    let best = first;
    let least = Number.POSITIVE_INFINITY;
    for (const view of this.camera.viewsOf(box)) {
      const aside = before
        ? Math.hypot(
            (x - view.x) * view.zoom - (x - before.x) * before.zoom,
            (y - view.y) * view.zoom - (y - before.y) * before.zoom,
          )
        : 0;
      const cost = this.covered(view) + (1 - view.zoom / first.zoom) * SMALLER + aside / ASTRAY;
      if (cost < least) {
        best = view;
        least = cost;
      }
      if (least === 0) break;
    }
    return best;
  }

  /** How many of these stars lie under text in a view. Those that are highlighted count for several. */
  private covered({ x, y, zoom }: View, stars: Iterable<StarActor> = this.scene.stars.values()): number {
    const { width, height } = this.camera;
    let count = 0;
    for (const { index, quiet, to, goal, fleet, size } of stars) {
      if (index < 0 || quiet) continue;
      const left = (to.x - x) * zoom + width / 2;
      const top = (to.y - y) * zoom + height / 2;
      const r = 3 + footprint(goal.radius, fleet, size) * bodyScale(zoom);
      for (const { x0, y0, x1, y1 } of this.taken) {
        if (left <= x0 - r || left >= x1 + r || top <= y0 - r || top >= y1 + r) continue;
        count += goal.emphasis > 0 ? LIT : 1;
        break;
      }
    }
    return count;
  }

  zoomBy(factor: number): void {
    this.camera.zoomBy(factor);
    this.wake();
  }

  /**
   * Moves the view only when a star is hidden or under a panel. Its trail to the centre has to be in view as well,
   * unless the view was moved by hand: then it stays as close as it is, if nobody asked for the trail.
   */
  nudge(id: string, trail = !this.camera.held): void {
    const { camera } = this;
    const stars = trail ? this.trailFrom(id) : [this.scene.stars.get(id)].filter((star) => star !== undefined);
    if (stars.length === 0) return;
    camera.reveal(placesOf(stars), { seconds: 0.6, margin: ROOM });
    const aside = this.stepAside(stars, camera.heading);
    if (aside) camera.fly(aside, 0.6);
    this.wake();
  }

  /** A star and those on its way to the centre. */
  private trailFrom(id: string): StarActor[] {
    const { stars, snapshot } = this.scene;
    return snapshot ? trailOf(snapshot.structure, id).flatMap((step) => stars.get(step) ?? []) : [];
  }

  /** The nearest view in which none of these stars is under text; null when that is so already, or cannot be. */
  private stepAside(stars: readonly StarActor[], from: View): View | null {
    if (this.covered(from, stars) === 0) return null;
    const { width, height, insets } = this.camera;
    const { minX, minY, maxX, maxY } = placesOf(stars);
    for (let far = 20; far <= 260; far += 20) {
      for (const [x, y] of ASIDE) {
        const view = { ...from, x: from.x - (x * far) / from.zoom, y: from.y - (y * far) / from.zoom };
        const left = (minX - view.x) * view.zoom + width / 2;
        const right = (maxX - view.x) * view.zoom + width / 2;
        const top = (minY - view.y) * view.zoom + height / 2;
        const bottom = (maxY - view.y) * view.zoom + height / 2;
        const isInside =
          Math.min(left - insets.left, top - insets.top) >= EDGE &&
          Math.min(width - insets.right - right, height - insets.bottom - bottom) >= EDGE;
        if (isInside && this.covered(view, stars) === 0) return view;
      }
    }
    return null;
  }

  /** The next star in a direction, for the arrow keys. */
  neighbour(from: string, dx: number, dy: number): string | null {
    const start = this.scene.stars.get(from) ?? this.scene.focus;
    if (!start) return null;
    let best: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const actor of this.scene.stars.values()) {
      if (actor === start || actor.index < 0 || actor.quiet) continue;
      const x = actor.to.x - start.to.x;
      const y = actor.to.y - start.to.y;
      const distance = Math.hypot(x, y);
      const facing = (x * dx + y * dy) / Math.max(1e-6, distance);
      if (facing < 0.5) continue;
      const score = distance / facing ** 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = actor.id;
      }
    }
    return best;
  }

  // Replay -------------------------------------------------------------------------------------

  play(speed = 1): void {
    const { snapshot } = this.scene;
    if (!snapshot || this.disposed) return;
    if (!this.replay || this.replay.done) {
      this.arrivals.clear();
      this.replay = new Replay(this.scene, snapshot, (flow, flux) => this.land(flow, flux));
    }
    this.replay.playing = true;
    this.replay.speed = speed;
    this.ended = null;
    this.labels.refresh();
    this.events.onReplay?.(this.replay.status());
    this.wake();
  }

  pauseReplay(): void {
    if (!this.replay) return;
    this.replay.playing = false;
    this.events.onReplay?.(this.replay.status());
    this.wake();
  }

  setSpeed(speed: number): void {
    if (this.replay) this.replay.speed = speed;
  }

  /** Jumps the replay to a moment, starting it (paused) when it is not running. */
  seek(time: number): void {
    const { snapshot } = this.scene;
    if (!snapshot) return;
    if (!this.replay) {
      this.arrivals.clear();
      this.replay = new Replay(this.scene, snapshot, (flow, flux) => this.land(flow, flux));
      this.replay.playing = false;
    }
    this.replay.seek(this.replay.progressAt(time));
    this.ended = null;
    this.labels.refresh();
    this.events.onReplay?.(this.replay.status());
    this.wake();
  }

  stopReplay(): void {
    if (!this.replay) return;
    this.replay.stop();
    this.replay = null;
    this.ended = null;
    this.comets.begin();
    this.labels.refresh();
    this.events.onReplay?.(null);
    this.wake();
  }

  private land(flow: FlowActor, flux: number): void {
    if (flux > 0 && flow.goal.width > 3) this.ripple(flow.to.to, 0.4);
  }

  // Pointer ------------------------------------------------------------------------------------

  /** The star or flow at a screen position. Touch gets a wider reach. */
  pick(at: Point, touch = false): Target | null {
    const { camera, scene } = this;
    const { zoom } = camera;
    // Everything is compared in map units, so only the pointer has to be converted.
    const { x, y } = camera.toMap(at);
    const body = bodyScale(zoom) / zoom;
    let found: StarActor | null = null;
    let nearest = Number.POSITIVE_INFINITY;
    for (const actor of scene.starRows) {
      if (actor.index < 0 || actor.presence < 0.4 || actor.quiet) continue;
      const r = actor.radius * body;
      const orbits = actor.moons.length > 0 ? actor.moons.at(-1)!.radius * body * 0.7 : 0;
      const slack = Math.max((touch ? 15 : 7) / zoom, orbits);
      const dx = Math.abs(actor.x - x);
      const dy = Math.abs(actor.y - y);
      if (dx > r + slack || dy > r + slack) continue;
      const distance = Math.sqrt(dx * dx + dy * dy) - r;
      if (distance < slack && distance < nearest) {
        nearest = distance;
        found = actor;
      }
    }
    if (found) return { type: "star", id: found.id };

    let link: FlowActor | null = null;
    nearest = (touch ? 13 : 7) / zoom;
    for (const flow of scene.flowRows) {
      if (flow.index < 0 || flow.goal.alpha <= 0 || flow.reveal < 0.9) continue;
      // Faint ties cross the whole map, so they only answer once a star has lit them.
      if (flow.role !== "trail" && flow.emphasis < 0.3) continue;
      const { from: a, to: b, bend } = flow;
      const cx = (a.x + b.x) / 2 + (b.y - a.y) * bend;
      const cy = (a.y + b.y) / 2 - (b.x - a.x) * bend;
      // The curve never leaves the triangle of its two ends and the point it bends towards.
      if (x < Math.min(a.x, b.x, cx) - nearest || x > Math.max(a.x, b.x, cx) + nearest) continue;
      if (y < Math.min(a.y, b.y, cy) - nearest || y > Math.max(a.y, b.y, cy) + nearest) continue;
      let px = a.x;
      let py = a.y;
      for (let i = 1; i <= PIECES; i++) {
        const t = i / PIECES;
        const u = 1 - t;
        const qx = u * u * a.x + 2 * u * t * cx + t * t * b.x;
        const qy = u * u * a.y + 2 * u * t * cy + t * t * b.y;
        const distance = segmentDistance(x, y, px, py, qx, qy);
        if (distance < nearest) {
          nearest = distance;
          link = flow;
        }
        px = qx;
        py = qy;
      }
    }
    return link && this.linkOf(link);
  }

  /** A flow as a pair of stars, the one nearer the centre first. */
  private linkOf(flow: FlowActor): Target {
    const [a, b] = flow.from.index <= flow.to.index ? [flow.from.id, flow.to.id] : [flow.to.id, flow.from.id];
    return { type: "link", a, b };
  }

  hoverAt(at: Point | null): void {
    const target = at && !this.replay ? this.pick(at) : null;
    this.sky.style.cursor = target ? "pointer" : this.movable ? "grab" : "default";
    const place = at ?? { x: 0, y: 0 };
    if (same(target, this.scene.hover)) {
      clearTimeout(this.intent);
      this.pointed = target;
      if (target) this.events.onHover?.(target, place);
      return;
    }
    if (this.pointed !== null && same(target, this.pointed)) return;
    this.pointed = target;
    clearTimeout(this.intent);
    this.intent = setTimeout(() => this.hoverOn(target, place), INTENT[target?.type ?? "nothing"]);
  }

  private hoverOn(target: Target | null, at: Point): void {
    if (this.disposed) return;
    if (this.scene.setHover(target)) {
      this.labels.refresh();
      this.wake();
    }
    this.events.onHover?.(target, at);
  }

  selectAt(at: Point, touch: boolean): void {
    this.clicked = this.pick(at, touch);
    this.events.onSelect?.(this.clicked);
  }

  /** The view may already be moving after the first click, so the second one means the same star. */
  openSelected(): void {
    if (this.clicked?.type === "star") this.events.onOpen?.(this.clicked.id);
  }

  /** Something the loop cannot see has changed: draw again. */
  wake(): void {
    this.stirred = true;
    if (!this.frame && !this.paused && !this.disposed) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  /**
   * The map drawn once more for a picture of about `pixels` pixels. It shows the whole map within the
   * margins, or the part on screen when the view was moved by hand.
   */
  picture(pixels: number, margins: Insets, taken: readonly Rect[]): Picture {
    const { x, y, zoom, width, height, held } = this.camera;
    const scale = Math.min(3, Math.sqrt(pixels / (width * height)));
    const camera = Object.assign(new Camera(), { x, y, zoom, width, height, insets: margins });
    const box = held ? null : this.scene.bounds((actor) => !actor.quiet);
    if (box) Object.assign(camera, camera.viewOf(box));

    const sky = document.createElement("canvas");
    const renderer = new Renderer(sky, this.palette);
    const live = this.scene.onRows;
    this.scene.onRows = (moons, moonCount, streams, streamCount) => {
      live?.(moons, moonCount, streams, streamCount);
      renderer.setMoons(moons, moonCount);
      renderer.setStreams(streams, streamCount);
    };
    this.scene.layRows();
    this.scene.onRows = live;
    this.scene.update(0);
    renderer.draw(this.compose(scale, camera));

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ink = canvas.getContext("2d")!;
    // The drawing buffer is only readable until the browser presents it, so copy it right away.
    ink.drawImage(sky, 0, 0, canvas.width, canvas.height);
    renderer.dispose();
    ink.setTransform(scale, 0, 0, scale, 0, 0);
    if (this.framed) this.drawChartFrame(ink, camera, { x: width, from: 0, to: height }, taken);
    new Labels(this.palette).draw(ink, {
      scene: this.scene,
      camera,
      dt: 0,
      limit: this.labelLimit * 2,
      taken,
      announcements: [],
      instantly: true,
    });
    return { canvas, width, height, scale };
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.intent);
    cancelAnimationFrame(this.frame);
    this.resizing.disconnect();
    this.detachInput();
    this.renderer.dispose();
    this.sky.remove();
    this.text.remove();
  }

  // Drawing ------------------------------------------------------------------------------------

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.host;
    if (width === 0 || height === 0) return;
    const changed = this.camera.width !== width || this.camera.height !== height;
    this.camera.width = width;
    this.camera.height = height;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.text.width = Math.round(width * this.dpr);
    this.text.height = Math.round(height * this.dpr);
    if (changed) this.edge = this.chartEdge;
    if (changed && !this.camera.held) this.fit(0);
    this.labels.refresh();
    this.wake();
  }

  private readonly tick = (now: number): void => {
    const elapsed = (now - this.last) / 1000;
    this.last = now;
    this.frame = 0;
    this.watchPace(elapsed);
    // A long gap (a busy tab, a breakpoint) must not fling things across the screen.
    const dt = Math.min(0.05, Math.max(0, elapsed));
    this.time += dt;
    const { stirred } = this;
    this.stirred = false;

    if (this.replay) this.replay.update(dt, this.camera.zoom, this.comets, this.still);
    else if (this.arrivals.any) {
      this.arrivals.update(dt, this.camera.zoom, this.comets, ({ flow, share }) => {
        flow.to.flash = Math.max(flow.to.flash, 0.7);
        this.ripple(flow.to, 0.5 + share);
        this.scene.stir();
      });
      this.stirred = true;
    }
    const moving = !this.scene.settled;
    this.scene.update(dt);
    this.camera.update(dt);
    this.selectedFor += dt;
    this.edge += (this.chartEdge - this.edge) * (this.still ? 1 : 1 - Math.exp(-dt * 8));
    for (const wave of this.waves) wave.age += dt;
    while (this.waves[0] && this.waves[0].age > WAVE_LIFE) this.waves.shift();
    const ambientGoal = this.still || this.replay ? 0 : 1;
    this.ambient += (ambientGoal - this.ambient) * (this.still ? 1 : 1 - Math.exp(-dt * 3));

    this.renderer.draw(this.compose(this.slow ? BLURRIEST : this.dpr * this.sharpness));
    this.drawText(dt, stirred || moving);
    if (this.replay) {
      if (this.replay.done && this.replay.playing) {
        this.replay.playing = false;
        this.ended = 0;
      }
      this.events.onReplay?.(this.replay.status());
      if (this.ended !== null) this.ended += dt;
      if (this.ended !== null && this.ended > LINGER) this.stopReplay();
    }

    const busy =
      !this.still ||
      this.stirred ||
      !this.scene.settled ||
      this.camera.moving ||
      this.labels.restless ||
      (this.replay?.playing ?? false) ||
      this.ended !== null;
    if (busy && !this.paused) this.frame = requestAnimationFrame(this.tick);
    else if (this.slow && !this.paused) this.renderer.draw(this.compose(this.dpr));
  };

  /** Redraws names and rules, unless they would come out the same: a map at rest costs no text. */
  private drawText(dt: number, changed: boolean): void {
    const { ink, camera, drawn, labels, edge } = this;
    const { x, y, zoom } = camera;
    const moved = drawn.x !== x || drawn.y !== y || drawn.zoom !== zoom || Math.abs(drawn.edge - edge) > 0.05;
    if (!changed && !moved && !labels.restless && !this.replay && this.selectedFor > 1.2) return;
    drawn.x = x;
    drawn.y = y;
    drawn.zoom = zoom;
    drawn.edge = edge;
    ink.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ink.clearRect(0, 0, camera.width, camera.height);
    if (this.framed) {
      const { insets, height } = camera;
      const beside = insets.right > 160;
      const right = { x: edge, from: beside ? 112 : 0, to: beside ? height - insets.bottom - 6 : height };
      this.drawChartFrame(ink, camera, right, this.taken);
    }
    labels.draw(ink, {
      scene: this.scene,
      camera,
      dt,
      limit: this.labelLimit,
      taken: this.taken,
      announcements: this.replay?.announcements ?? this.arrivals.announcements,
    });
  }

  private drawChartFrame(
    ink: CanvasRenderingContext2D,
    camera: Camera,
    right: FrameMarks["right"],
    taken: readonly Rect[],
  ): void {
    const { scene } = this;
    const { focus } = scene;
    const selection = scene.snapshot?.selection;
    const target = selection?.type === "star" ? scene.stars.get(selection.id) : undefined;
    drawFrame(ink, camera, this.palette, {
      right,
      taken,
      centre: focus ? camera.toScreen(focus) : null,
      target: target
        ? { at: camera.toScreen(target), strength: this.still ? 1 : 1 - Math.exp(-this.selectedFor * 7) }
        : null,
    });
  }

  /** Trades sharpness for speed when a device cannot keep up, and in the end what moves by itself. */
  private watchPace(elapsed: number): void {
    if (elapsed <= 0 || this.slow) return;
    // One long wait is the page doing something else. Several in a row are a computer without a graphics card.
    this.gaps = elapsed > 0.25 ? this.gaps + 1 : 0;
    if (elapsed > 0.25 && this.gaps < 3) return;
    this.slowFrames =
      elapsed > 0.024 ? this.slowFrames + Math.max(1, elapsed / 0.05) : Math.max(0, this.slowFrames - 0.5);
    if (this.slowFrames <= 30) return;
    this.slowFrames = 0;
    const crawls = elapsed > 0.09;
    const least = BLURRIEST / this.dpr;
    if (this.sharpness > least) this.sharpness = crawls ? least : Math.max(least, this.sharpness * 0.78);
    else if (crawls) {
      this.slow = true;
      this.setStill(this.asked);
    }
  }

  /** Gathers what the renderer needs. The frame is the same object every time, filled anew. */
  private compose(dpr: number, camera = this.camera): Frame {
    const { scene, shot, waves, waveTable } = this;
    this.drawRings();
    waveTable.fill(0);
    for (let i = 0; i < waves.length; i++) {
      const wave = waves[i]!;
      const fade = Math.max(0, 1 - wave.age / WAVE_LIFE);
      waveTable[i * 4] = wave.x;
      waveTable[i * 4 + 1] = wave.y;
      waveTable[i * 4 + 2] = wave.age * WAVE_SPEED;
      waveTable[i * 4 + 3] = wave.strength * fade ** 1.6;
    }
    const { focus } = scene;
    shot.width = camera.width;
    shot.height = camera.height;
    shot.dpr = dpr;
    shot.camera = camera;
    shot.time = this.time;
    shot.stars = scene.starTable;
    shot.starCount = scene.starRows.length;
    shot.flows = scene.flowTable;
    shot.flowCount = scene.flowRows.length;
    shot.version = scene.version;
    shot.since = scene.since;
    shot.orbits = scene.orbitTable;
    shot.orbitCount = this.framed ? scene.orbitCount : 0;
    shot.comets = this.comets.table;
    shot.cometCount = this.replay || this.arrivals.any ? this.comets.count : 0;
    shot.rings = this.rings;
    shot.ringCount = this.ringCount;
    shot.heart.x = focus ? (focus.x - camera.x) * camera.zoom + camera.width / 2 : camera.width / 2;
    shot.heart.y = focus ? (focus.y - camera.y) * camera.zoom + camera.height / 2 : camera.height / 2;
    shot.ambient = this.ambient;
    shot.arrows = this.still ? 0.8 : 0;
    shot.still = this.still;
    return shot;
  }

  private ring(
    actor: StarActor,
    beyond: number,
    pixels: number,
    line: number,
    tint: Rgb,
    alpha: number,
    shape: Shape,
    turn = 0,
    squash = 1,
    tilt = 0,
  ): void {
    if (alpha < 0.004) return;
    if ((this.ringCount + 1) * RING_FLOATS > this.rings.length) {
      const bigger = new Float32Array(this.rings.length * 2);
      bigger.set(this.rings);
      this.rings = bigger;
    }
    const { rings } = this;
    const o = this.ringCount++ * RING_FLOATS;
    rings[o] = actor.row;
    rings[o + 1] = beyond;
    rings[o + 2] = pixels;
    rings[o + 3] = line;
    rings[o + 4] = tint[0];
    rings[o + 5] = tint[1];
    rings[o + 6] = tint[2];
    rings[o + 7] = alpha;
    rings[o + 8] = squash;
    rings[o + 9] = tilt;
    rings[o + 10] = shape;
    rings[o + 11] = turn;
  }

  private drawRings(): void {
    const { scene, palette, time, still } = this;
    const { snapshot } = scene;
    this.ringCount = 0;
    if (!snapshot) return;
    // Any star can flash while things change. At rest only those with something around them matter.
    for (const actor of scene.settled ? scene.ringed : scene.starRows) {
      const quiet = 1 - actor.dim * 0.82;
      const { size } = actor;
      if (!actor.quiet) {
        for (const { tier, radius } of actor.moons) {
          const alpha = (0.24 + 0.2 * actor.emphasis) * quiet;
          this.ring(actor, radius, 0, 0.8, palette[tier], alpha, Shape.ellipse, 0, actor.squash, actor.tilt);
        }
        if (actor.landmark) this.ring(actor, FRAME * size, 0, 1.1, palette.blue200, 0.62 * quiet, Shape.hexagon);
        if (actor.star.busy) {
          const beyond = footprint(0, actor.fleet, size) + DOTS * size;
          this.ring(actor, beyond, 1, 2, palette.blue200, 0.66 * quiet, Shape.dots, still ? 0 : time * 0.012);
        }
      }
      if (actor.charging) {
        // Listening: hexagons travel outwards while the history is read.
        for (let i = 0; i < (still ? 1 : 2); i++) {
          const t = still ? 0.4 : (time * 0.75 + i * 0.5) % 1;
          this.ring(actor, 0, 4 + t * 46, 1.3, palette.blue200, (1 - t) ** 1.6 * 0.85, Shape.hexagon);
        }
      }
      if (actor.flash > 0.02) {
        const out = 1 - actor.flash;
        this.ring(actor, 0, 5 + out * 34, 1.2, palette.text1, actor.flash * 0.5, Shape.hexagon);
      }
    }
    const { focus } = scene;
    if (focus && this.framed) {
      const turn = still ? 0 : time * 0.0035;
      const reach = footprint(0, focus.fleet);
      this.ring(focus, reach, 34, 1, palette.blue300, 0.34 * (1 - focus.dim * 0.6), Shape.dial, turn);
    }
    const { selection } = snapshot;
    if (selection?.type === "star") this.mark(selection.id);
    else if (selection) {
      this.mark(selection.a);
      this.mark(selection.b);
    }
  }

  /** Four corners that close in on a selected star. */
  private mark(id: string): void {
    const actor = this.scene.stars.get(id);
    if (!actor) return;
    const closing = this.still ? 1 : 1 - Math.exp(-this.selectedFor * 9);
    const orbits = footprint(0, actor.fleet, actor.size);
    this.ring(actor, orbits, 8 + (1 - closing) * 26, 1.7, this.palette.text1, closing, Shape.corners);
  }
}

/** The box around the places where stars belong. */
function placesOf(stars: readonly StarActor[]): Box {
  const [xs, ys] = [stars.map(({ to }) => to.x), stars.map(({ to }) => to.y)];
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Distance from a point to a straight piece of line, all in plain numbers. */
function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  const px = x - ax - t * dx;
  const py = y - ay - t * dy;
  return Math.sqrt(px * px + py * py);
}
