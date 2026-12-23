/**
 * The globe engine: state, time and input. It keeps the network, the camera and the running events, and
 * hands them to `Graphics` to draw.
 */
import { Vector3 } from "three/webgpu";
import { CameraRig, type Inset } from "./camera";
import { playBlock, WAVE_LIFE, type Wave, waveFront } from "./choreography";
import { Graphics } from "./graphics";
import { type InputTarget, listen } from "./input";
import type { Land } from "./land";
import { type Palette, readPalette } from "./palette";
import { CRAWL, GAP, Governor, initialTier, pixelRatio, TIERS } from "./quality";
import { GHOST, MAX_WAVES } from "./shading";
import { COLUMN_PITCH, type Layout, layoutNodes } from "./sites";
import type { GlobeBlockEvent, GlobeHandle, GlobeNode, GlobeOptions, GlobeStats, GlobeView } from "./types";

const REACH = 12; // CSS pixels around a node that count as on it
const REVEAL_TIME = 2.3;
const MORPH_TIME = 1.5;
/** At rest, faster displays skip frames: nothing on screen moves quickly enough to need them. */
const CALM_INTERVAL = 11.5;
/** Marks reach their full size once a planet radius covers this many CSS pixels in front of the camera. */
const MARK_SIZE = 400;
const RAD = Math.PI / 180;

const NO_INSET: Inset = { top: 0, right: 0, bottom: 0, left: 0 };

export class Engine implements GlobeHandle, InputTarget {
  private graphics: Graphics;
  private readonly canvas: HTMLCanvasElement;
  private readonly options: GlobeOptions;
  private readonly palette: Palette;
  private readonly land: Land | null;
  private readonly rig = new CameraRig();
  private readonly governor = new Governor();
  private readonly cleanups: (() => void)[] = [];

  private quality: GlobeStats["quality"];
  private auto: boolean;
  private resolution = 1;
  private still: boolean;

  private width = 0;
  private height = 0;
  private ratio = 1;

  // What decides whether frames are drawn at all.
  private paused = false;
  private onScreen = true;
  private lost = false;
  private disposed = false;
  private request = 0;
  private stale = true;
  private lastFrame = 0;

  private time = 1;
  private reveal = 0;
  private revealing = false;
  private morph = 1;
  /** 0..1 progress from the previous highlight to the current one */
  private relight = 1;
  /** 0..1 how far the rest of the network is dimmed */
  private hush = 0;
  /** engine time until which a scheduled event may still have marks to show */
  private busyUntil = 0;
  /** engine time from which events may play: after the opening */
  private ready = 0;

  private layout: Layout = layoutNodes([]);
  private held: string[] | null = null;
  private waves: Wave[] = [];
  private lastBlock = -100;
  /** a block that arrived while nothing was drawn, and when */
  private missed: { event: GlobeBlockEvent; at: number } | null = null;

  private pointer: { x: number; y: number } | null = null;
  private hovered = -1;
  private hoverX = 0;
  private hoverY = 0;
  private selected: string | null = null;
  private wanted: string | null = null;
  private goal: string | null = null;
  /** whether the canvas has had a size yet */
  private sized = false;

  private frames = 0;
  private counted = 0;
  private fps = 0;
  private cpu = 0;
  private gpu: number | null = null;
  /** when the context was lost, lately */
  private losses: number[] = [];

  /** resolves when the GPU resources are really gone */
  released: Promise<void> = Promise.resolve();

  static async create(canvas: HTMLCanvasElement, options: GlobeOptions, land: Promise<Land | null>): Promise<Engine> {
    const palette = readPalette(canvas);
    const quality = initialTier(options.quality ?? "auto");
    let engine: Engine | null = null;
    let lostEarly = false;
    const graphics = await Graphics.create({
      canvas,
      forceWebGL: options.backend === "webgl2",
      // Whoever picks a quality by hand gets the globe all the same.
      needsCard: (options.quality ?? "auto") === "auto",
      palette,
      land,
      tier: TIERS[quality],
      onLost: () => {
        lostEarly = true;
        engine?.recover();
      },
    });
    engine = new Engine(canvas, options, palette, await land, graphics, quality);
    if (lostEarly) engine.recover();
    return engine;
  }

  private constructor(
    canvas: HTMLCanvasElement,
    options: GlobeOptions,
    palette: Palette,
    land: Land | null,
    graphics: Graphics,
    quality: GlobeStats["quality"],
  ) {
    this.canvas = canvas;
    this.options = { ...options };
    this.palette = palette;
    this.land = land;
    this.graphics = graphics;
    this.quality = quality;
    this.auto = (options.quality ?? "auto") === "auto";
    this.still = options.reducedMotion ?? false;
    this.rig.still = this.still;
    this.reveal = this.still ? 1 : 0;
    this.revealing = !this.still;
    this.ready = this.still ? 0 : this.time + REVEAL_TIME * 0.8;
    if (options.profile) graphics.profile();

    if (options.interactive !== false) this.cleanups.push(listen(canvas, this));
    this.observe();
    this.measure();
    this.install();
    this.wake();
  }

  get backend(): "webgpu" | "webgl2" {
    return this.graphics.backend;
  }

  // The contract.

  setNodes(nodes: GlobeNode[]): void {
    if (this.disposed) return;
    const previous = this.layout.count > 0 ? this.layout : null;
    const next = layoutNodes(nodes);
    if (previous && sameLayout(previous, next)) return;
    const hoveredId = this.hovered >= 0 ? previous?.ids[this.hovered] : undefined;
    this.layout = next;
    this.graphics.nodes.setLayout(next, previous, this.time);
    this.graphics.pads.setLayout(next);
    this.rig.setNetwork(next.position, next.count);
    this.hovered = hoveredId === undefined ? -1 : (next.index.get(hoveredId) ?? -1);
    this.morph = this.still ? 1 : 0;
    if (!previous && !this.still) {
      // First light: the nodes come up once the land has.
      const wait = Math.max(0, (1 - this.reveal) * REVEAL_TIME * 0.55);
      this.morph = -wait / MORPH_TIME;
      this.ready = this.time + wait + MORPH_TIME * 0.75;
    }
    if (this.held) this.applyHeld();
    if (this.wanted !== null) this.goTo(this.wanted);
    this.invalidate();
  }

  emitBlock(event: GlobeBlockEvent): void {
    if (this.disposed) return;
    if (!this.awake) {
      // Do not save up blocks for later: only a very recent one still plays when the globe comes back.
      this.missed = { event, at: performance.now() };
      return;
    }
    const at = Math.max(this.time + 0.02, this.ready, this.lastBlock + 0.45);
    if (at > this.time + 4) return;
    this.lastBlock = at;
    playBlock(
      {
        layout: this.layout,
        nodes: this.graphics.nodes,
        effects: this.graphics.effects,
        palette: this.palette,
        startWave: (wave) => {
          if (this.waves.length >= MAX_WAVES) this.waves.shift();
          this.waves.push(wave);
        },
      },
      event,
      at,
      this.still,
    );
    this.busyUntil = Math.max(this.busyUntil, at + 6);
    this.invalidate();
  }

  focus(target: { id: string } | GlobeView | null): void {
    if (this.disposed) return;
    if (target === null) {
      this.wanted = null;
      this.goal = null;
      this.selected = null;
      this.rig.rest();
    } else if ("id" in target) {
      this.goTo(target.id);
    } else {
      // Places come from geolocation services; one bad number would blind the camera for good.
      if (!Number.isFinite(target.lat) || !Number.isFinite(target.lon)) return;
      const zoom = Number.isFinite(target.zoom) ? target.zoom : 1;
      this.wanted = null;
      this.goal = null;
      this.selected = null;
      this.rig.flyTo(target.lat, target.lon, zoom, zoom > 1.25);
    }
    this.invalidate();
  }

  private goTo(id: string): void {
    const n = this.layout.index.get(id);
    this.selected = id;
    if (n === undefined) {
      // Not here yet: go as soon as setNodes brings it.
      this.wanted = id;
      return;
    }
    this.wanted = null;
    // Asking again for the same node must not restart the flight.
    if (this.goal === id) return;
    this.goal = id;
    const site = this.layout.sites[this.layout.site[n]!]!;
    const [x, y, z] = site.position;
    const p = this.layout.position;
    const height = Math.hypot(p[n * 3]!, p[n * 3 + 1]!, p[n * 3 + 2]!) - 1;
    const zoom = this.rig.towerZoom(site.height);
    // A tall tower is framed whole; otherwise the camera looks at the node itself.
    const lift = zoom < this.rig.siteZoom ? site.height / 2 : height * 0.8;
    this.rig.flyTo(Math.asin(y) / RAD, Math.atan2(x, z) / RAD, zoom, true, lift);
  }

  setHighlight(ids: string[] | null): void {
    if (this.disposed) return;
    if (this.held === ids || (this.held && ids && sameList(this.held, ids))) return;
    this.held = ids ? [...ids] : null;
    this.applyHeld();
    this.invalidate();
  }

  private applyHeld(): void {
    const set = new Set<number>();
    for (const id of this.held ?? []) {
      const n = this.layout.index.get(id);
      if (n !== undefined) set.add(n);
    }
    // While the highlight fades out, the last set stays as it was.
    if (!this.held) return;
    this.graphics.nodes.setHeld(set);
    this.relight = this.still ? 1 : 0;
  }

  setOptions(options: Pick<GlobeOptions, "quality" | "reducedMotion" | "inset" | "feather">): void {
    if (this.disposed) return;
    if (options.quality !== undefined && options.quality !== (this.auto ? "auto" : this.quality)) {
      this.auto = options.quality === "auto";
      this.quality = initialTier(options.quality);
      this.resolution = 1;
      this.governor.reset();
      this.graphics.setTier(TIERS[this.quality]);
      this.resize();
    }
    if (options.reducedMotion !== undefined && options.reducedMotion !== this.still) {
      this.still = options.reducedMotion;
      this.rig.still = this.still;
      if (this.still) {
        this.reveal = 1;
        this.revealing = false;
        this.morph = 1;
        this.waves = [];
        this.ready = 0;
      }
    }
    if (options.inset !== undefined) {
      this.options.inset = options.inset;
      this.resize();
    }
    if (options.feather !== undefined) this.options.feather = options.feather;
    this.invalidate();
  }

  setPaused(paused: boolean): void {
    if (this.disposed || this.paused === paused) return;
    this.paused = paused;
    this.wake();
  }

  project(id: string): { x: number; y: number } | null {
    const n = this.layout.index.get(id);
    if (this.disposed || n === undefined) return null;
    return this.locate(n) ? { x: point.x, y: point.y } : null;
  }

  stats(): GlobeStats {
    return {
      fps: this.fps,
      cpu: this.cpu,
      gpu: this.gpu,
      quality: this.quality,
      pixelRatio: this.ratio,
      drawCalls: this.graphics.info.calls,
      triangles: this.graphics.info.triangles,
      nodes: this.layout.count,
      sites: this.layout.sites.length,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.request);
    this.request = 0;
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.length = 0;
    this.released = this.graphics.dispose(this.lost);
  }

  // Input.

  hold(): void {
    this.rig.hold();
    this.goal = null;
    this.invalidate();
  }

  drag(dx: number, dy: number, dt: number): void {
    this.rig.drag(dx, dy, dt);
    this.goal = null;
    this.invalidate();
  }

  release(stalled: number): void {
    this.rig.release(stalled);
    this.invalidate();
  }

  zoomBy(factor: number): void {
    this.rig.zoomBy(factor);
    this.goal = null;
    this.invalidate();
  }

  rotateBy(dLat: number, dLon: number): void {
    this.rig.rotateBy(dLat / Math.sqrt(this.rig.zoom), dLon / Math.sqrt(this.rig.zoom));
    this.goal = null;
    this.invalidate();
  }

  reset(): void {
    this.focus(null);
  }

  hover(x: number, y: number): void {
    this.pointer = { x, y };
    this.stale = true;
    this.invalidate();
  }

  leave(): void {
    this.pointer = null;
    this.setHovered(-1);
    this.invalidate();
  }

  click(x: number, y: number): void {
    const n = this.pick(x, y);
    this.selected = n < 0 ? null : this.layout.ids[n]!;
    this.invalidate();
    this.options.onSelect?.(this.selected);
  }

  // Frames.

  private get awake(): boolean {
    return !this.disposed && !this.lost && !this.paused && this.onScreen && this.width > 0 && !document.hidden;
  }

  /** Something changed that needs drawing. */
  private invalidate(): void {
    this.stale = true;
    if (this.request === 0 && this.awake) this.request = requestAnimationFrame(this.tick);
  }

  /** Starts or stops drawing after a change in visibility. */
  private wake(): void {
    if (!this.awake) {
      cancelAnimationFrame(this.request);
      this.request = 0;
      this.graphics.rest();
      return;
    }
    this.lastFrame = 0;
    this.governor.reset();
    const { missed } = this;
    this.missed = null;
    if (missed && performance.now() - missed.at < 2500) this.emitBlock(missed.event);
    this.invalidate();
  }

  private readonly tick = (now: number): void => {
    this.request = 0;
    if (!this.awake) return;
    this.request = requestAnimationFrame(this.tick);
    const interval = this.lastFrame === 0 ? 16.7 : now - this.lastFrame;
    if (interval < CALM_INTERVAL && !this.rig.urgent) return;
    const first = this.lastFrame === 0;
    this.lastFrame = now;
    const dt = Math.min(interval / 1000, 0.1);
    const active = this.advance(dt);
    if (!active && !this.stale) {
      // Nothing moves: stop until something does.
      cancelAnimationFrame(this.request);
      this.request = 0;
      this.lastFrame = 0;
      this.graphics.rest();
      return;
    }
    this.draw(dt);
    if (!first && this.auto) this.spendLess(this.governor.frame(interval));
    this.frames++;
    if (now - this.counted >= 1000) {
      this.fps = Math.round((this.frames * 1000) / (now - this.counted));
      this.frames = 0;
      this.counted = now;
    }
  };

  /** Moves everything on by `dt` seconds. Returns whether anything is still in motion. */
  private advance(dt: number): boolean {
    const { graphics } = this;
    this.time += dt;

    if (this.reveal < 1 && this.revealing) this.reveal = Math.min(1, this.reveal + dt / REVEAL_TIME);
    if (this.morph < 1) this.morph = Math.min(1, this.morph + dt / MORPH_TIME);
    if (this.relight < 1) this.relight = Math.min(1, this.relight + dt / 0.35);
    const target = this.held ? 1 : 0;
    const hushing = Math.abs(target - this.hush) > 0.001;
    this.hush = this.still || !hushing ? target : this.hush + (target - this.hush) * (1 - Math.exp(-6 * dt));

    this.rig.update(dt);
    const playing = graphics.effects.update(this.time);
    this.waves = this.waves.filter((wave) => this.time - wave.at < WAVE_LIFE);
    if (this.time > 3000 && !playing && this.waves.length === 0) this.rebase();

    return (
      !this.still ||
      this.rig.moving ||
      playing ||
      hushing ||
      this.morph < 1 ||
      this.relight < 1 ||
      this.time < this.busyUntil
    );
  }

  private draw(dt: number): void {
    const { graphics, rig } = this;
    const { frame } = graphics;
    const began = performance.now();
    if (devicePixelRatio !== this.seenRatio) this.resize();

    rig.apply(graphics.camera);
    frame.time.value = this.time;
    frame.scale.value = rig.pixelsPerUnit * this.ratio;
    // The key light rides with the camera, up and to the left, a little behind the planet.
    frame.key.value.set(-0.66, 0.62, -0.05).normalize().applyQuaternion(graphics.camera.quaternion);
    const opening = 1 - (1 - this.reveal) ** 2;
    frame.reveal.value = opening;
    if (this.reveal < 1) frame.revealFrom.value.copy(graphics.camera.position).normalize();
    frame.hush.value = this.hush;
    graphics.nodes.morph.value = Math.max(0, this.morph);
    graphics.nodes.hold.value = this.relight;
    graphics.nodes.twinkle.value = this.still ? 0 : 1;
    graphics.effects.still.value = this.still ? 1 : 0;
    graphics.pads.shown.value = Math.max(0, this.morph) ** 2;
    this.writeWaves();

    const closeness = frame.scale.value / rig.altitude;
    const fullSize = closeness / this.ratio / MARK_SIZE;
    frame.mark.value = Math.max(this.ratio * Math.min(1, Math.max(0.5, fullSize)), 0.75);
    graphics.nodes.setCloseness((COLUMN_PITCH / 2) * closeness);
    graphics.land?.setScale(closeness / this.ratio, TIERS[this.quality].coarse);
    graphics.planet.glare.value = 1 - rig.closeness * 0.5;
    // Close to the ground a view through the planet only confuses.
    frame.ghost.value = GHOST * (1 - rig.closeness * 0.72);
    graphics.planet.tide.value = this.still ? 0.35 : (this.time * 0.035) % 1;
    graphics.post.feather.value.set(
      (this.options.feather ?? 0) / this.width,
      (this.options.feather ?? 0) / this.height,
    );
    this.boundPlanet();
    this.follow(dt);

    graphics.render(dt);
    this.stale = false;
    this.cpu += (performance.now() - began - this.cpu) * 0.05;
    if (graphics.gpuTime !== null) {
      this.gpu = this.gpu === null ? graphics.gpuTime : this.gpu + (graphics.gpuTime - this.gpu) * 0.1;
    }
    this.options.onFrame?.();
  }

  private writeWaves(): void {
    const { waveFront: front, waveShape: shape } = this.graphics.frame;
    let glow = 0;
    for (let n = 0; n < MAX_WAVES; n++) {
      const a = front.array![n] as { set(x: number, y: number, z: number, w: number): void };
      const b = shape.array![n] as { set(x: number, y: number, z: number, w: number): void };
      const wave = this.waves[n];
      const age = wave ? this.time - wave.at : -1;
      if (!wave || age < 0) {
        a.set(0, 0, 1, 0);
        b.set(0, 1, 0, 0);
        continue;
      }
      const life = Math.min(1, age / WAVE_LIFE);
      const swell = Math.min(1, age / 0.14) * (1 - life) ** 1.7 * wave.strength;
      const flash = Math.min(1, age / 0.07) * Math.exp(-age * 2.1) * wave.strength;
      a.set(wave.origin[0], wave.origin[1], wave.origin[2], waveFront(age));
      b.set(swell, 0.032 + 0.026 * age, flash, 0.0125 * swell);
      glow = Math.max(glow, Math.exp(-age * 1.5) * Math.min(1, age / 0.1));
    }
    this.graphics.planet.pulse.value = glow;
  }

  /** The screen area the planet and its atmosphere can touch, so the rest is not shaded. */
  private boundPlanet(): void {
    const { camera, planet } = this.graphics;
    const distance = camera.position.length();
    const reach = 1.62;
    if (distance <= reach * 1.02) {
      planet.bounds.set(-1, -1, 1, 1);
      return;
    }
    // The outline of a sphere seen in perspective, widened to a square around its centre.
    corner.set(0, 0, 0).applyMatrix4(camera.matrixWorldInverse);
    const cx = corner.x / -corner.z;
    const cy = corner.y / -corner.z;
    const radius = reach / Math.sqrt(distance * distance - reach * reach);
    const spread = radius * (1 + cx * cx + cy * cy) * 1.04;
    const e = camera.projectionMatrix.elements;
    const x = (v: number) => e[0]! * v - e[8]!;
    const y = (v: number) => e[5]! * v - e[9]!;
    const clip = (v: number) => Math.min(1, Math.max(-1, v));
    planet.bounds.set(clip(x(cx - spread)), clip(y(cy - spread)), clip(x(cx + spread)), clip(y(cy + spread)));
  }

  // Pointer.

  /** Keeps the hovered node, its label and the reticles in place as things move. */
  private follow(dt: number): void {
    if (this.pointer) this.setHovered(this.pick(this.pointer.x, this.pointer.y));
    const { hover, selected } = this.graphics;
    const chip = ((COLUMN_PITCH / 2) * this.graphics.frame.scale.value) / this.rig.altitude;
    const ease = this.still ? 1 : 1 - Math.exp(-14 * dt);
    const place = (reticle: typeof hover, n: number, base: number) => {
      const on = n >= 0;
      if (on) {
        const p = this.layout.position;
        reticle.at.set(p[n * 3]!, p[n * 3 + 1]!, p[n * 3 + 2]!);
      }
      reticle.opacity.value += ((on ? 1 : 0) - reticle.opacity.value) * ease;
      reticle.radius.value =
        Math.max(base * this.ratio, chip * 1.55 + 4 * this.ratio) * (1.5 - 0.5 * reticle.opacity.value);
      reticle.mesh.visible = reticle.opacity.value > 0.01;
    };
    const chosen = this.selected === null ? -1 : (this.layout.index.get(this.selected) ?? -1);
    place(hover, this.hovered === chosen ? -1 : this.hovered, 7.5);
    place(selected, chosen, 12);
    selected.turn.value = this.still ? 0 : Math.sin(this.time * 0.5) * 0.12;
  }

  private setHovered(n: number): void {
    const known = this.hovered;
    if (n < 0) {
      if (known < 0) return;
      this.hovered = -1;
      this.rig.attentive = false;
      if (this.options.interactive !== false) this.canvas.style.cursor = "grab";
      this.options.onHover?.(null, 0, 0);
      return;
    }
    if (!this.locate(n)) return;
    const moved = Math.abs(point.x - this.hoverX) + Math.abs(point.y - this.hoverY) > 0.5;
    if (n === known && !moved) return;
    this.hovered = n;
    this.hoverX = point.x;
    this.hoverY = point.y;
    this.rig.attentive = true;
    if (n !== known) this.canvas.style.cursor = "pointer";
    this.options.onHover?.(this.layout.ids[n]!, point.x, point.y);
  }

  /** The node nearest to a place on the canvas, or -1. */
  private pick(x: number, y: number): number {
    const chip = (((COLUMN_PITCH / 2) * this.graphics.frame.scale.value) / this.rig.altitude / this.ratio) * 1.3;
    const reach = Math.max(REACH, chip);
    const held = this.held ? new Set(this.held) : null;
    let best = -1;
    let bestScore = reach;
    for (let n = 0; n < this.layout.count; n++) {
      if (!this.locate(n, x, y, reach)) continue;
      let score = Math.hypot(point.x - x, point.y - y) + point.depth * 60;
      if (held && !held.has(this.layout.ids[n]!)) score += reach * 0.6;
      if (score < bestScore || best < 0) {
        best = n;
        bestScore = score;
      }
    }
    return best;
  }

  /**
   * Projects a node into `point`. False when the planet hides it, or when it lies further than `reach`
   * from (nearX, nearY).
   */
  private locate(n: number, nearX?: number, nearY?: number, reach = 0): boolean {
    const { camera } = this.graphics;
    const p = this.layout.position;
    const x = p[n * 3]!;
    const y = p[n * 3 + 1]!;
    const z = p[n * 3 + 2]!;
    const v = camera.matrixWorldInverse.elements;
    const e = camera.projectionMatrix.elements;
    const vx = v[0]! * x + v[4]! * y + v[8]! * z + v[12]!;
    const vy = v[1]! * x + v[5]! * y + v[9]! * z + v[13]!;
    const vz = v[2]! * x + v[6]! * y + v[10]! * z + v[14]!;
    if (vz > -0.001) return false;
    const sx = ((e[0]! * vx + e[8]! * vz) / -vz) * 0.5 + 0.5;
    const sy = 0.5 - ((e[5]! * vy + e[9]! * vz) / -vz) * 0.5;
    const px = sx * this.width;
    const py = sy * this.height;
    if (nearX !== undefined && (Math.abs(px - nearX) > reach || Math.abs(py - nearY!) > reach)) return false;
    const c = camera.position;
    const dx = x - c.x;
    const dy = y - c.y;
    const dz = z - c.z;
    const length = Math.hypot(dx, dy, dz);
    const closest = -(c.x * dx + c.y * dy + c.z * dz) / length;
    if (closest < length && c.lengthSq() - closest * closest < 0.996) return false;
    point.x = px;
    point.y = py;
    point.depth = length - this.rig.altitude;
    return true;
  }

  // Size, visibility, quality.

  private observe(): void {
    const resize = new ResizeObserver(() => {
      if (!this.measure()) return;
      // Draw at once: a resized canvas is blank, and waiting a frame would flicker.
      if (this.awake) {
        this.advance(0);
        this.draw(1 / 60);
      }
      this.wake();
    });
    resize.observe(this.canvas);
    const visible = new IntersectionObserver((entries) => {
      const seen = entries[entries.length - 1]!.isIntersecting;
      if (seen === this.onScreen) return;
      this.onScreen = seen;
      this.wake();
    });
    visible.observe(this.canvas);
    const wake = () => this.wake();
    document.addEventListener("visibilitychange", wake);
    this.cleanups.push(
      () => resize.disconnect(),
      () => visible.disconnect(),
      () => document.removeEventListener("visibilitychange", wake),
    );
  }

  private seenRatio = 0;

  /** Reads the canvas size. Returns whether it changed. */
  private measure(): boolean {
    const { clientWidth, clientHeight } = this.canvas;
    if (clientWidth === this.width && clientHeight === this.height) return false;
    this.width = clientWidth;
    this.height = clientHeight;
    this.resize();
    return true;
  }

  private resize(): void {
    this.seenRatio = devicePixelRatio;
    this.rig.resize(this.width, this.height, { ...NO_INSET, ...this.options.inset });
    if (this.width === 0 || this.height === 0) return;
    if (!this.sized) {
      this.sized = true;
      // A node focused while the canvas had no size was framed for none. Frame it again.
      const id = this.goal;
      this.goal = null;
      if (id !== null) this.goTo(id);
    }
    this.ratio = pixelRatio(TIERS[this.quality], this.width, this.height, this.resolution);
    if (!this.lost) this.graphics.resize(this.width, this.height, this.ratio);
    this.stale = true;
  }

  /** One step down for frames that take `pace` milliseconds each, a large one when they crawl. 0: all is well. */
  private spendLess(pace: number): void {
    if (pace === 0) return;
    const crawls = pace > CRAWL;
    const low = this.quality === "low";
    if (pace > GAP || (crawls && low && this.resolution <= 0.7)) {
      // Nothing is left to save, and the page can hardly do anything else.
      this.dispose();
      this.options.onFail?.();
      return;
    }
    if (this.resolution > 0.7 && (low || !crawls)) {
      this.resolution = crawls ? 0.68 : this.resolution - 0.16;
    } else if (!low) {
      this.quality = this.quality === "high" ? "medium" : "low";
      this.resolution = 1;
      this.graphics.setTier(TIERS[this.quality]);
    } else return;
    this.resize();
  }

  // Life cycle.

  /** Hands the current state to fresh graphics. */
  private install(): void {
    const { graphics } = this;
    this.resize();
    if (this.layout.count > 0) {
      graphics.nodes.setLayout(this.layout, null, this.time);
      graphics.pads.setLayout(this.layout);
    }
    if (this.held) this.applyHeld();
  }

  private rebase(): void {
    const by = 10 - this.time;
    this.time += by;
    this.ready += by;
    this.lastBlock += by;
    this.busyUntil += by;
    this.graphics.effects.shiftTime(by);
    this.graphics.nodes.shiftTime(by);
  }

  /** The browser took the graphics context away. Build everything again from the state kept here. */
  recover(): void {
    if (this.disposed || this.lost) return;
    this.lost = true;
    this.wake();
    const old = this.graphics;
    const { backend } = old;
    const restored =
      backend === "webgl2"
        ? new Promise<void>((resolve) =>
            this.canvas.addEventListener("webglcontextrestored", () => resolve(), { once: true }),
          )
        : new Promise<void>((resolve) => setTimeout(resolve, 400));
    void old
      .dispose(true)
      .then(() => restored)
      .then(async () => {
        if (this.disposed) return;
        // A few losses over a long session are normal; many in a short time mean it will not hold.
        const now = performance.now();
        this.losses = [...this.losses.filter((at) => now - at < 10 * 60_000), now];
        if (this.losses.length > 4) {
          this.options.onFail?.();
          return;
        }
        const graphics = await Graphics.create({
          canvas: this.canvas,
          forceWebGL: backend === "webgl2",
          needsCard: false,
          palette: this.palette,
          land: this.land,
          tier: TIERS[this.quality],
          onLost: () => this.recover(),
        });
        if (this.disposed) {
          await graphics.dispose();
          return;
        }
        this.graphics = graphics;
        if (this.options.profile) graphics.profile();
        this.lost = false;
        this.waves = [];
        this.reveal = 1;
        this.morph = 1;
        this.install();
        this.wake();
      })
      .catch((error) => {
        console.warn("globe: could not restore the graphics context", error);
        this.options.onFail?.();
      });
  }
}

// Scratch space, so that drawing a frame allocates nothing.
const point = { x: 0, y: 0, depth: 0 };
const corner = new Vector3();

function sameLayout(a: Layout, b: Layout): boolean {
  if (a.count !== b.count) return false;
  for (let n = 0; n < a.count; n++) {
    if (a.ids[n] !== b.ids[n] || a.tier[n] !== b.tier[n]) return false;
    for (let k = n * 3; k < n * 3 + 3; k++) if (a.position[k] !== b.position[k]) return false;
  }
  return true;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, n) => x === b[n]);
