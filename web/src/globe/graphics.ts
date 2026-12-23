/**
 * Everything that lives on the GPU. The engine owns the state; this can be thrown away and built again
 * from it, which is how the globe comes back after a lost context.
 */
import { ColorManagement, GPUTimer, NoToneMapping, PerspectiveCamera, type Renderer, Scene } from "three/webgpu";
import type { Land } from "./land";
import { createEffects, type EffectsLayer } from "./layers/effects";
import { createHoneycomb, type HoneycombLayer } from "./layers/honeycomb";
import { createNodes, type NodeLayer } from "./layers/nodes";
import { createPads, type PadLayer } from "./layers/pads";
import { createPlanet, type PlanetLayer } from "./layers/planet";
import { createReticle, type Reticle } from "./layers/reticle";
import { createSky, type SkyLayer } from "./layers/sky";
import type { Palette } from "./palette";
import { Post } from "./post";
import type { Tier } from "./quality";
import { createRenderer } from "./renderer";
import { createFrame, type Frame } from "./shading";

export interface GraphicsOptions {
  canvas: HTMLCanvasElement;
  forceWebGL: boolean;
  /** fail where the processor would have to do the drawing, for want of a graphics card */
  needsCard: boolean;
  palette: Palette;
  /** A promise is waited for while the device starts. It must not reject. */
  land: Land | null | Promise<Land | null>;
  tier: Tier;
  onLost(message: string): void;
}

export class Graphics {
  readonly camera = new PerspectiveCamera();
  readonly frame: Frame;
  readonly planet: PlanetLayer;
  readonly land: HoneycombLayer | null;
  readonly sky: SkyLayer;
  readonly pads: PadLayer;
  readonly nodes: NodeLayer;
  readonly effects: EffectsLayer;
  readonly hover: Reticle;
  readonly selected: Reticle;
  readonly post: Post;
  readonly backend: "webgpu" | "webgl2";
  private readonly scene = new Scene();
  private readonly renderer: Renderer;
  private readonly canvas: HTMLCanvasElement;
  private timer: GPUTimer | null = null;
  private timing = false;
  gpuTime: number | null = null;
  private gone = false;

  static async create(options: GraphicsOptions): Promise<Graphics> {
    const { renderer, onProcessor } = createRenderer(options.canvas, options.forceWebGL);
    renderer.onDeviceLost = (info) => options.onLost(info.message);
    try {
      const start = renderer.init().catch((cause) => {
        throw new Error("The globe needs WebGPU or WebGL 2, and this browser could start neither.", { cause });
      });
      await start;
      if (options.needsCard && onProcessor()) {
        throw new Error("The globe needs a graphics card. Without one every frame would hold up the page.");
      }
      const graphics = new Graphics(renderer, options, await options.land);
      await graphics.warmUp();
      return graphics;
    } catch (error) {
      await renderer.dispose().catch(() => {});
      throw error;
    }
  }

  private constructor(renderer: Renderer, { canvas, palette, tier }: GraphicsOptions, land: Land | null) {
    this.renderer = renderer;
    this.canvas = canvas;
    this.backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? "webgpu" : "webgl2";
    // The composite pass writes display values itself, straight to the canvas.
    renderer.toneMapping = NoToneMapping;
    renderer.outputColorSpace = ColorManagement.workingColorSpace;
    renderer.setClearColor(0x000000, 0);
    renderer.sortObjects = true;
    renderer.info.autoReset = false;
    // The engine paces frames, see `rest`.
    renderer.frameAutoUpdate = false;
    this.camera.matrixAutoUpdate = false;
    this.scene.matrixWorldAutoUpdate = false;

    const frame = createFrame(land);
    this.frame = frame;
    this.sky = createSky(frame, palette);
    this.planet = createPlanet(frame, palette);
    this.land = land ? createHoneycomb(frame, palette, land) : null;
    this.pads = createPads(frame, palette);
    this.nodes = createNodes(frame, palette);
    this.effects = createEffects(frame);
    this.hover = createReticle(frame, palette, "hover");
    this.selected = createReticle(frame, palette, "selected");
    this.scene.add(
      this.sky.mesh,
      this.planet.mesh,
      ...(this.land ? [this.land.mesh] : []),
      this.pads.mesh,
      ...this.nodes.meshes,
      ...this.effects.meshes,
      this.hover.mesh,
      this.selected.mesh,
    );
    this.post = new Post(tier.samples);
    this.post.bloom.value = tier.bloom ? BLOOM : 0;
  }

  /** Builds every pipeline before the first visible frame, without blocking the page for long. */
  private async warmUp(): Promise<void> {
    const hidden = this.scene.children.filter((mesh) => !mesh.visible);
    for (const mesh of hidden) mesh.visible = true;
    this.post.setSize(16, 16);
    this.renderer.setRenderTarget(this.post.scene);
    await this.renderer.compileAsync(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    for (const mesh of hidden) mesh.visible = false;
  }

  setTier(tier: Tier): void {
    this.post.bloom.value = tier.bloom ? BLOOM : 0;
    if (this.post.scene.samples !== tier.samples) {
      this.post.scene.samples = tier.samples;
      this.post.scene.dispose();
    }
  }

  /** Size in CSS pixels, and device pixels per CSS pixel. */
  resize(width: number, height: number, ratio: number): void {
    const w = Math.max(1, Math.round(width * ratio));
    const h = Math.max(1, Math.round(height * ratio));
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h);
    this.frame.size.value.set(w, h);
    this.frame.dpr.value = ratio;
  }

  render(dt: number): void {
    if (this.gone) return;
    const { renderer } = this;
    renderer.info.reset();
    renderer.updateFrame(dt);
    const measure = this.timer !== null && !this.timing;
    if (measure) this.timer!.begin();
    renderer.setRenderTarget(this.post.scene);
    renderer.render(this.scene, this.camera);
    this.post.render(renderer);
    if (measure) {
      this.timing = true;
      void this.timer!.end().then(
        (result) => {
          this.timing = false;
          if (result) this.gpuTime = result.delta;
        },
        () => {
          this.timing = false;
        },
      );
    }
  }

  /**
   * three.js keeps an animation frame loop of its own alive once something has rendered. Stopping it
   * between frames lets a paused globe cost nothing at all; the next render starts it again.
   */
  rest(): void {
    (this.renderer as unknown as { _animation?: { stop?(): void } })._animation?.stop?.();
  }

  profile(): void {
    this.timer ??= new GPUTimer(this.renderer);
  }

  get info(): { calls: number; triangles: number } {
    return { calls: this.renderer.info.render.drawCalls, triangles: this.renderer.info.render.triangles };
  }

  /** Frees the GPU. `lost`: the context is already gone. */
  async dispose(lost = false): Promise<void> {
    if (this.gone) return;
    this.gone = true;
    this.renderer.onDeviceLost = () => {};
    this.rest();
    for (const layer of [
      this.sky,
      this.planet,
      this.land,
      this.pads,
      this.nodes,
      this.effects,
      this.hover,
      this.selected,
    ])
      layer?.dispose();
    this.post.dispose();
    this.frame.dispose();
    this.scene.clear();
    const gl = this.backend === "webgl2" && !lost ? this.canvas.getContext("webgl2") : null;
    await this.renderer.dispose().catch(() => {});
    // Browsers allow few WebGL contexts at a time, so hand this one back now instead of waiting for the
    // garbage collector. `reviveContext` gets it back if the canvas is used again.
    if (gl) releaseContext(this.canvas, gl);
  }
}

const BLOOM = 0.55;

const released = new WeakMap<HTMLCanvasElement, WEBGL_lose_context>();

function releaseContext(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext): void {
  const handle = gl.getExtension("WEBGL_lose_context");
  if (!handle || gl.isContextLost()) return;
  // Without preventDefault a lost context can never be restored.
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault(), { once: true });
  handle.loseContext();
  released.set(canvas, handle);
}

/** Brings back the WebGL context of a canvas whose last engine was disposed. */
export async function reviveContext(canvas: HTMLCanvasElement): Promise<void> {
  const handle = released.get(canvas);
  if (!handle) return;
  released.delete(canvas);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2000);
    canvas.addEventListener(
      "webglcontextrestored",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    // The loss itself is reported in a later task; asking for the context back before that is an error.
    setTimeout(() => handle.restoreContext(), 0);
  });
}
