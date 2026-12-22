/**
 * The map on screen: a WebGL canvas for the sky, stars and flows, a second canvas for text, and one
 * frame loop that moves everything, answers the pointer and runs the replay. It draws only while
 * something changes or money is streaming, and never while hidden.
 */

import { addressLabel } from "@/lib/labels";
import { Camera, type Insets } from "./camera";
import { drawFrame, type FrameMarks } from "./frame";
import { bodyScale, type Frame, Renderer, RING_FLOATS } from "./gl/renderer";
import { attachInput } from "./input";
import { Labels, type Rect } from "./labels";
import type { Point } from "./layout";
import { fleetSize, footprint, orbitRadii } from "./look";
import { type Palette, type Rgb, readPalette } from "./palette";
import { Replay, type ReplayStatus } from "./replay";
import { Comets, type FlowActor, orbitPlane, pointOnFlow, Scene, type StarActor, type Target } from "./scene";
import type { Snapshot } from "./session";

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
const NO_INSETS: Insets = { top: 24, right: 24, bottom: 24, left: 24 };

export interface Picture {
  canvas: HTMLCanvasElement;
  /** size in CSS pixels, and canvas pixels per CSS pixel */
  width: number;
  height: number;
  scale: number;
}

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
  private readonly detachInput: () => void;
  private readonly resizing: ResizeObserver;
  private rings = new Float32Array(RING_FLOATS * 64);
  private ringCount = 0;
  private readonly waves: Wave[] = [];
  private readonly waveTable = new Float32Array(16);
  private replay: Replay | null = null;
  /** seconds since the replay played to its end; null while it has not */
  private ended: number | null = null;
  private frame = 0;
  private last = 0;
  private time = 0;
  private dpr = 1;
  /** share of the full resolution, lowered when frames take too long */
  private sharpness = 1;
  private slowFrames = 0;
  private paused = false;
  private still: boolean;
  private stirred = true;
  private selectedFor = 0;
  /** what the last click was on */
  private clicked: Target | null = null;
  private ambient = 0;
  private fitted = false;
  private disposed = false;

  constructor(host: HTMLElement, options: StageOptions = {}) {
    this.host = host;
    this.events = options;
    this.still = options.still ?? false;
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
    this.ink = this.text.getContext("2d")!;
    host.append(this.sky, this.text);

    this.scene.onRows = (moons, moonCount, streams, streamCount) => {
      this.renderer.setMoons(moons, moonCount);
      this.renderer.setStreams(streams, streamCount);
    };
    this.setStill(this.still);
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
    if (before === snapshot) return;
    // A running replay belongs to the map it started from.
    if (this.replay && (before?.structure !== snapshot.structure || before.weights !== snapshot.weights)) {
      this.stopReplay();
    }
    const arrivals = this.scene.apply(snapshot);
    if (before?.selection !== snapshot.selection) this.selectedFor = 0;
    this.labels.refresh();

    const placesChanged = before?.places !== snapshot.places;
    const recentred = before !== null && before.focus !== snapshot.focus;
    if (arrivals.length > 0) this.welcome(arrivals);
    if (recentred) {
      const focus = this.scene.focus;
      this.camera.held = false;
      if (focus) this.camera.flyTo(focus.to, Math.max(this.camera.zoom, 0.8), 1.1);
    } else if (placesChanged) {
      if (!this.camera.held) this.fit(this.fitted ? 1.25 : 0);
      else {
        const box = this.scene.bounds((actor) => arrivals.includes(actor));
        if (box) this.camera.reveal(box, 1.1);
      }
    }
    this.wake();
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

  /** Says which parts of the canvas panels cover. The view follows, unless `refit` is off or it was moved by hand. */
  setInsets(insets: Insets, refit = true): void {
    const before = this.camera.insets;
    const moved = (["top", "right", "bottom", "left"] as const).some(
      (side) => Math.abs(before[side] - insets[side]) > 3,
    );
    this.camera.insets = insets;
    if (moved && refit && !this.camera.held && this.fitted) this.fit(0.6);
    this.wake();
  }

  /** Areas labels keep out of, CSS pixels. */
  setTaken(taken: readonly Rect[]): void {
    this.taken = taken;
    this.labels.refresh();
    this.wake();
  }

  /** Where the chart ends: at the edge of the canvas, or short of a panel on the right. */
  private get chartEdge(): number {
    const { width, insets } = this.camera;
    return insets.right > 160 ? width - insets.right + 18 : width;
  }

  setStill(still: boolean): void {
    this.still = still;
    this.scene.still = still;
    this.camera.still = still;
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
    const box = this.scene.bounds((actor) => !actor.quiet || this.scene.stars.size < 3);
    this.camera.held = false;
    if (!box) return;
    this.fitted = true;
    this.camera.fly(this.camera.viewOf(box), this.still ? 0 : seconds);
    this.labels.refresh();
    this.wake();
  }

  zoomBy(factor: number): void {
    this.camera.zoomBy(factor);
    this.wake();
  }

  /** Brings a star into view without changing the zoom more than needed. */
  goTo(id: string): void {
    const actor = this.scene.stars.get(id);
    if (!actor) return;
    this.camera.held = true;
    this.camera.flyTo(actor.to, Math.max(this.camera.zoom, 1), 0.85);
    this.wake();
  }

  /** Moves the view only when a star is hidden or under a panel. */
  nudge(id: string): void {
    const actor = this.scene.stars.get(id);
    if (!actor) return;
    const r = 60 / this.camera.zoom;
    const { x, y } = actor.to;
    this.camera.reveal({ minX: x - r, maxX: x + r, minY: y - r, maxY: y + r }, 0.6);
    this.wake();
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
    if (!snapshot) return;
    if (!this.replay || this.replay.done) {
      this.replay = new Replay(this.scene, snapshot, (flow, transfer) => this.land(flow, transfer.flux));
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
      this.replay = new Replay(this.scene, snapshot, (flow, transfer) => this.land(flow, transfer.flux));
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
    const most = Math.max(1e-9, ...this.scene.flowRows.map((f) => (f === flow ? f.goal.width : 0)));
    if (flux > 0 && most > 3) this.ripple(flow.to.to, 0.4);
  }

  // Pointer ------------------------------------------------------------------------------------

  /** The star or flow at a screen position. Touch gets a wider reach. */
  pick(at: Point, touch = false): Target | null {
    const { camera, scene } = this;
    const scale = bodyScale(camera.zoom);
    let best: Target | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const actor of scene.stars.values()) {
      if (actor.index < 0 || actor.presence < 0.4 || actor.quiet) continue;
      const p = camera.toScreen(actor);
      const r = actor.radius * scale;
      const distance = Math.hypot(p.x - at.x, p.y - at.y) - r;
      const moons = fleetSize(actor.fleet) > 0 ? footprint(actor.radius, actor.fleet) * scale - r : 0;
      const slack = Math.max(touch ? 15 : 7, moons * 0.7);
      if (distance < slack && distance < bestDistance) {
        bestDistance = distance;
        best = { type: "star", id: actor.id };
      }
    }
    if (best) return best;
    let nearest = touch ? 13 : 7;
    for (const flow of scene.flows.values()) {
      if (flow.index < 0 || flow.goal.alpha <= 0 || flow.reveal < 0.9) continue;
      let previous = camera.toScreen(pointOnFlow(flow, 0));
      for (let i = 1; i <= 18; i++) {
        const next = camera.toScreen(pointOnFlow(flow, i / 18));
        const distance = segmentDistance(at, previous, next);
        if (distance < nearest) {
          nearest = distance;
          best = this.linkOf(flow);
        }
        previous = next;
      }
    }
    return best;
  }

  /** A flow as a pair of stars, the one nearer the centre first. */
  private linkOf(flow: FlowActor): Target {
    const [a, b] = flow.from.index <= flow.to.index ? [flow.from.id, flow.to.id] : [flow.to.id, flow.from.id];
    return { type: "link", a, b };
  }

  hoverAt(at: Point | null): void {
    const target = at && !this.replay ? this.pick(at) : null;
    this.sky.style.cursor = target ? "pointer" : this.movable ? "grab" : "default";
    if (this.scene.setHover(target)) {
      this.labels.refresh();
      this.wake();
    }
    this.events.onHover?.(target, at ?? { x: 0, y: 0 });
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
    this.stirred = false;

    this.replay?.update(dt, this.camera.zoom, this.comets, this.still);
    this.scene.update(dt);
    this.camera.update(dt);
    this.selectedFor += dt;
    this.edge += (this.chartEdge - this.edge) * (this.still ? 1 : 1 - Math.exp(-dt * 8));
    for (const wave of this.waves) wave.age += dt;
    while (this.waves[0] && this.waves[0].age > WAVE_LIFE) this.waves.shift();
    const ambientGoal = this.still || this.replay ? 0 : 1;
    this.ambient += (ambientGoal - this.ambient) * (this.still ? 1 : 1 - Math.exp(-dt * 3));

    this.renderer.draw(this.compose(this.dpr * this.sharpness));
    const { ink } = this;
    ink.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ink.clearRect(0, 0, this.camera.width, this.camera.height);
    if (this.framed) {
      const { insets, height } = this.camera;
      const beside = insets.right > 160;
      const right = { x: this.edge, from: beside ? 112 : 0, to: beside ? height - insets.bottom - 6 : height };
      this.drawChartFrame(ink, this.camera, right, this.taken);
    }
    this.labels.draw(ink, {
      scene: this.scene,
      camera: this.camera,
      dt,
      limit: this.labelLimit,
      taken: this.taken,
      announcements: this.replay?.announcements ?? [],
    });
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
  };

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

  /** Trades sharpness for speed when a device cannot keep up. */
  private watchPace(elapsed: number): void {
    if (elapsed <= 0 || elapsed > 0.25) return;
    this.slowFrames = elapsed > 0.024 ? this.slowFrames + 1 : Math.max(0, this.slowFrames - 0.5);
    if (this.slowFrames > 30 && this.sharpness * this.dpr > BLURRIEST) {
      this.sharpness = Math.max(BLURRIEST / this.dpr, this.sharpness * 0.78);
      this.slowFrames = 0;
    }
  }

  private compose(dpr: number, camera = this.camera): Frame {
    const { scene } = this;
    this.drawRings();
    this.waveTable.fill(0);
    this.waves.forEach((wave, i) => {
      const fade = Math.max(0, 1 - wave.age / WAVE_LIFE);
      this.waveTable.set([wave.x, wave.y, wave.age * WAVE_SPEED, wave.strength * fade ** 1.6], i * 4);
    });
    const focus = scene.focus;
    return {
      width: camera.width,
      height: camera.height,
      dpr,
      camera,
      time: this.time,
      stars: scene.starTable,
      starCount: scene.starRows.length,
      flows: scene.flowTable,
      flowCount: scene.flowRows.length,
      comets: this.comets.table,
      cometCount: this.replay ? this.comets.count : 0,
      rings: this.rings,
      ringCount: this.ringCount,
      waves: this.waveTable,
      heart: focus ? camera.toScreen(focus) : { x: camera.width / 2, y: camera.height / 2 },
      ambient: this.ambient,
      arrows: this.still ? 0.8 : 0,
      lattice: 0.11,
      still: this.still,
    };
  }

  private ring(
    actor: StarActor,
    beyond: number,
    pixels: number,
    line: number,
    tint: Rgb,
    alpha: number,
    plane: { squash: number; tilt: number },
    shape: 0 | 1 | 2 | 3,
    turn = 0,
  ): void {
    if (alpha < 0.004) return;
    if ((this.ringCount + 1) * RING_FLOATS > this.rings.length) {
      const bigger = new Float32Array(this.rings.length * 2);
      bigger.set(this.rings);
      this.rings = bigger;
    }
    const at = this.ringCount++ * RING_FLOATS;
    this.rings.set([actor.row, beyond, pixels, line, ...tint, alpha, plane.squash, plane.tilt, shape, turn], at);
  }

  private drawRings(): void {
    const { scene, palette, time, still } = this;
    const { snapshot } = scene;
    this.ringCount = 0;
    if (!snapshot) return;
    const flat = { squash: 1, tilt: 0 };
    for (const actor of scene.starRows) {
      const quiet = 1 - actor.dim * 0.82;
      if (actor.fleet && !actor.quiet) {
        const plane = orbitPlane(actor.id);
        for (const { tier, radius } of orbitRadii(actor.fleet, 0)) {
          this.ring(actor, radius, 0, 0.8, palette[tier], (0.24 + 0.2 * actor.emphasis) * quiet, plane, 0);
        }
      }
      if (addressLabel(actor.id) && !actor.quiet) {
        this.ring(actor, 3.6, 0, 1.1, palette.blue200, 0.62 * quiet, flat, 1);
      }
      if (actor.charging) {
        // Listening: hexagons travel outwards while the history is read.
        for (const offset of still ? [0.4] : [0, 0.5]) {
          const t = still ? offset : (time * 0.75 + offset) % 1;
          this.ring(actor, 0, 4 + t * 46, 1.3, palette.blue200, (1 - t) ** 1.6 * 0.85, flat, 1);
        }
      }
      if (actor.flash > 0.02) {
        const out = 1 - actor.flash;
        this.ring(actor, 0, 5 + out * 34, 1.2, palette.text1, actor.flash * 0.5, flat, 1);
      }
    }
    const { focus } = scene;
    if (focus && this.framed) {
      const turn = still ? 0 : time * 0.0035;
      const reach = focus.fleet ? footprint(0, focus.fleet) : 0;
      this.ring(focus, reach, 34, 1, palette.blue300, 0.34 * (1 - focus.dim * 0.6), flat, 3, turn);
    }
    const { selection } = snapshot;
    const marks = selection ? (selection.type === "star" ? [selection.id] : [selection.a, selection.b]) : [];
    const closing = still ? 1 : 1 - Math.exp(-this.selectedFor * 9);
    for (const id of marks) {
      const actor = scene.stars.get(id);
      if (!actor) continue;
      const orbits = actor.fleet ? footprint(0, actor.fleet) : 0;
      this.ring(actor, orbits, 8 + (1 - closing) * 26, 1.7, palette.text1, closing, flat, 2);
    }
  }
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
