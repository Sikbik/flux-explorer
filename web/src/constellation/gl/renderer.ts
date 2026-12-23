/** Draws one frame of the map from plain arrays. It holds no state about the map itself. */
import { openWebGL } from "@/lib/webgl";
import type { Palette, Rgb } from "../palette";
import { cloudNoise, NOISE_SIZE } from "./noise";
import { Instances, Program, Table } from "./program";
import { ARROW, DUST, FILAMENT, FILAMENT_STEPS, MOON, ORBIT, ORBIT_STEPS, RING, SKY, SPARK, STAR } from "./shaders";

/** Floats per row in the star and flow tables, and per moving part. */
export const STAR_FLOATS = 16;
export const FLOW_FLOATS = 12;
export const SPARK_FLOATS = 6;
export const RING_FLOATS = 12;
export const ORBIT_FLOATS = 12;
const DUST_GRAINS = 900;

export interface Frame {
  /** CSS pixels */
  width: number;
  height: number;
  dpr: number;
  camera: { x: number; y: number; zoom: number };
  /** seconds since the engine started */
  time: number;
  stars: Float32Array;
  starCount: number;
  flows: Float32Array;
  flowCount: number;
  /** changes when the two tables do, and how many seconds ago that was */
  version: number;
  since: number;
  /** halves of the orbits around the centre */
  orbits: Float32Array;
  orbitCount: number;
  /** transactions in flight during the replay */
  comets: Float32Array;
  cometCount: number;
  rings: Float32Array;
  ringCount: number;
  /** four waves of (map x, map y, radius, strength) */
  waves: Float32Array;
  /** where the centre star is, CSS pixels */
  heart: { x: number; y: number };
  /** 0..1, how much money streams along the flows */
  ambient: number;
  /** 0..1, how strongly arrowheads show on flows that are not highlighted */
  arrows: number;
  /** 0..1, brightness of the lattice */
  lattice: number;
  /** nothing moves on its own */
  still: boolean;
}

/** Stars grow slower than distances when zooming in, so zooming makes room. */
export const bodyScale = (zoom: number) => zoom ** 0.6;

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  /** the processor does the drawing, for want of a graphics card */
  readonly onProcessor: boolean;
  private readonly gl: WebGL2RenderingContext;
  private readonly palette: Palette;
  private parts: Parts | null = null;
  private moons: { data: Float32Array; count: number } = { data: new Float32Array(), count: 0 };
  private streams: { data: Float32Array; count: number } = { data: new Float32Array(), count: 0 };

  /** Throws when the browser has no WebGL2. */
  constructor(canvas: HTMLCanvasElement, palette: Palette) {
    this.canvas = canvas;
    this.palette = palette;
    const { gl, onProcessor } = openWebGL(canvas, {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "default",
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.onProcessor = onProcessor;
    this.parts = this.build();
    canvas.addEventListener("webglcontextlost", this.lost);
    canvas.addEventListener("webglcontextrestored", this.restored);
  }

  private readonly lost = (event: Event) => {
    event.preventDefault();
    this.parts = null;
  };

  private readonly restored = () => {
    this.parts = this.build();
    this.parts.moons.fill(this.moons.data, this.moons.count);
    this.parts.streams.fill(this.streams.data, this.streams.count);
  };

  /** FluxNodes in orbit; they only change when the map does. */
  setMoons(data: Float32Array, count: number): void {
    this.moons = { data, count };
    this.parts?.moons.fill(data, count);
  }

  /** The steady stream of money along every flow. */
  setStreams(data: Float32Array, count: number): void {
    this.streams = { data, count };
    this.parts?.streams.fill(data, count);
  }

  draw(frame: Frame): void {
    const { gl, parts, palette } = this;
    if (!parts || gl.isContextLost()) return;
    const { dpr, camera, time } = frame;
    const width = Math.max(1, Math.round(frame.width * dpr));
    const height = Math.max(1, Math.round(frame.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    const scale = camera.zoom * dpr;
    const body = bodyScale(camera.zoom) * dpr;

    parts.stars.bind(0, frame.stars, frame.starCount, frame.version);
    parts.flows.bind(1, frame.flows, frame.flowCount, frame.version);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, parts.noise);

    const world = (program: Program) =>
      program
        .use()
        .texture("uStars", 0)
        .texture("uFlows", 1)
        .set("uView", width, height)
        .set("uCamera", camera.x, camera.y, scale)
        .set("uBody", body)
        .set("uDpr", dpr)
        .set("uTime", time);
    const tint = (program: Program, name: string, color: Rgb) => program.set(name, color[0], color[1], color[2]);

    gl.disable(gl.BLEND);
    gl.bindVertexArray(parts.bare);
    const sky = world(parts.sky)
      .texture("uNoise", 2)
      .setArray("uWaves", frame.waves)
      .set("uHeart", frame.heart.x * dpr, frame.heart.y * dpr)
      .set("uLattice", frame.lattice);
    tint(sky, "uVoid", palette.void);
    tint(sky, "uDeep", palette.blue900);
    tint(sky, "uGlow", palette.blue600);
    tint(sky, "uLine", palette.blue400);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const still = frame.still ? 1 : 0;
    parts.dust.bind();
    tint(world(parts.grains).set("uStill", still), "uTint", palette.blue300);
    gl.drawArrays(gl.POINTS, 0, DUST_GRAINS);

    if (frame.orbitCount > 0) {
      parts.orbits.fill(frame.orbits, frame.orbitCount, frame.orbitCount * ORBIT_FLOATS);
      parts.orbits.bind();
      tint(world(parts.orbit), "uTint", palette.blue400);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (ORBIT_STEPS + 1) * 2, frame.orbitCount);
    }

    if (frame.flowCount > 0) {
      gl.bindVertexArray(parts.bare);
      world(parts.filament);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (FILAMENT_STEPS + 1) * 2, frame.flowCount);
      if (frame.ambient > 0.01 && parts.streams.count > 0) {
        parts.streams.bind();
        world(parts.spark).set("uAmbient", frame.ambient).set("uSince", frame.since);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, parts.streams.count);
      }
      gl.bindVertexArray(parts.bare);
      const arrow = world(parts.arrow).set("uArrow", 1, frame.arrows);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.flowCount);
      if (frame.arrows > 0.01) {
        // Once more half way, when nothing else shows the direction.
        arrow.set("uArrow", 0.5, frame.arrows);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.flowCount);
      }
      if (frame.cometCount > 0) {
        parts.comets.fill(frame.comets, frame.cometCount, frame.cometCount * SPARK_FLOATS);
        parts.comets.bind();
        world(parts.spark).set("uAmbient", 0);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.cometCount);
      }
    }

    if (frame.ringCount > 0) {
      parts.rings.fill(frame.rings, frame.ringCount, frame.ringCount * RING_FLOATS);
      parts.rings.bind();
      world(parts.ring);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.ringCount);
    }
    const moons = (half: number) => {
      if (parts.moons.count === 0) return;
      parts.moons.bind();
      world(parts.moon).set("uStill", still).set("uHalf", half);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, parts.moons.count);
    };
    moons(-1);
    if (frame.starCount > 0) {
      gl.bindVertexArray(parts.bare);
      const star = world(parts.star);
      tint(star, "uInk", palette.surface1);
      tint(star, "uCorona", palette.blue500);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.starCount);
    }
    moons(1);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.lost);
    this.canvas.removeEventListener("webglcontextrestored", this.restored);
    this.parts = null;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private build(): Parts {
    const { gl } = this;
    const noise = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, noise);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, NOISE_SIZE, NOISE_SIZE, 0, gl.RED, gl.UNSIGNED_BYTE, cloudNoise());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const dust = new Instances(gl, [4], true);
    let seed = 11;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    dust.fill(Float32Array.from({ length: DUST_GRAINS * 4 }, random), DUST_GRAINS);

    return {
      sky: new Program(gl, SKY),
      grains: new Program(gl, DUST),
      filament: new Program(gl, FILAMENT),
      spark: new Program(gl, SPARK),
      arrow: new Program(gl, ARROW),
      moon: new Program(gl, MOON),
      ring: new Program(gl, RING),
      orbit: new Program(gl, ORBIT),
      star: new Program(gl, STAR),
      stars: new Table(gl, STAR_FLOATS / 4),
      flows: new Table(gl, FLOW_FLOATS / 4),
      noise,
      bare: gl.createVertexArray()!,
      dust,
      streams: new Instances(gl, [4, 2]),
      comets: new Instances(gl, [4, 2]),
      moons: new Instances(gl, [4, 4, 2]),
      rings: new Instances(gl, [4, 4, 4]),
      orbits: new Instances(gl, [4, 4, 4]),
    };
  }
}

interface Parts {
  sky: Program;
  grains: Program;
  filament: Program;
  spark: Program;
  arrow: Program;
  moon: Program;
  ring: Program;
  orbit: Program;
  star: Program;
  stars: Table;
  flows: Table;
  noise: WebGLTexture;
  /** for shapes made from the vertex number alone */
  bare: WebGLVertexArrayObject;
  dust: Instances;
  streams: Instances;
  comets: Instances;
  moons: Instances;
  rings: Instances;
  orbits: Instances;
}
