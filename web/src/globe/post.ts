/**
 * From the HDR scene to the canvas: a progressive bloom (13-tap downsamples, tent upsamples) and one
 * composite pass that tone maps, softens the canvas edges, encodes and dithers.
 *
 * The canvas is transparent. Colour is written premultiplied and alpha never drops below the
 * brightest channel, so light composites correctly over whatever dark surface the page puts behind it.
 */
import {
  Fn,
  float,
  max,
  min,
  mix,
  screenCoordinate,
  smoothstep,
  sRGBTransferOETF,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  HalfFloatType,
  LinearFilter,
  NoBlending,
  NodeMaterial,
  QuadMesh,
  type Renderer,
  RenderTarget,
  type Texture,
  Vector2,
} from "three/webgpu";
import type { V2, V3 } from "./shading";

const LEVELS = 6;

interface Pass {
  material: NodeMaterial;
  target: RenderTarget;
}

export class Post {
  readonly scene: RenderTarget;
  /** overall strength of the bloom; 0 skips the passes */
  readonly bloom = uniform(0.85);
  readonly exposure = uniform(1);
  /** width of the soft canvas edge, as a share of the canvas per axis */
  readonly feather = uniform(new Vector2(0, 0));

  private readonly down: RenderTarget[] = [];
  private readonly up: RenderTarget[] = [];
  private readonly passes: Pass[] = [];
  private readonly texels: { texel: { value: Vector2 }; source: RenderTarget }[] = [];
  private readonly composite: NodeMaterial;
  private readonly quad: QuadMesh;

  constructor(samples: number) {
    this.scene = new RenderTarget(1, 1, {
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      samples,
      depthBuffer: true,
    });
    this.scene.texture.name = "globe scene";
    for (let n = 0; n < LEVELS; n++) {
      this.down.push(target(`globe bloom down ${n}`));
      if (n < LEVELS - 1) this.up.push(target(`globe bloom up ${n}`));
    }

    for (let n = 0; n < LEVELS; n++) {
      const source = n === 0 ? this.scene : this.down[n - 1]!;
      this.passes.push({
        material: pass(downsample(source.texture, this.texel(source), n === 0)),
        target: this.down[n]!,
      });
    }
    for (let n = LEVELS - 2; n >= 0; n--) {
      const wider = n === LEVELS - 2 ? this.down[LEVELS - 1]! : this.up[n + 1]!;
      const spread = 0.62 + n * 0.035;
      this.passes.push({
        material: pass(upsample(this.down[n]!.texture, wider.texture, this.texel(wider), spread)),
        target: this.up[n]!,
      });
    }
    this.composite = pass(this.finish());
    this.composite.name = "globe composite";
    this.quad = new QuadMesh(this.composite);
  }

  setSize(width: number, height: number): void {
    this.scene.setSize(width, height);
    let w = width;
    let h = height;
    for (let n = 0; n < LEVELS; n++) {
      w = Math.max(2, Math.round(w / 2));
      h = Math.max(2, Math.round(h / 2));
      this.down[n]!.setSize(w, h);
      this.up[n]?.setSize(w, h);
    }
    for (const { texel, source } of this.texels) texel.value.set(1 / source.width, 1 / source.height);
  }

  render(renderer: Renderer): void {
    if (this.bloom.value > 0) for (const { material, target } of this.passes) this.draw(renderer, material, target);
    this.draw(renderer, this.composite, null);
  }

  dispose(): void {
    this.scene.dispose();
    for (const t of this.down) t.dispose();
    for (const t of this.up) t.dispose();
    for (const p of this.passes) p.material.dispose();
    this.composite.dispose();
  }

  private draw(renderer: Renderer, material: NodeMaterial, to: RenderTarget | null): void {
    this.quad.material = material;
    renderer.setRenderTarget(to);
    this.quad.render(renderer);
  }

  private texel(source: RenderTarget) {
    const texel = uniform(new Vector2(1, 1));
    this.texels.push({ texel, source });
    return texel;
  }

  private finish() {
    return Fn(() => {
      const at = uv();
      const scene = vec4(texture(this.scene.texture, at)).toVar();
      const glow = texture(this.up[0]!.texture, at).rgb;
      const color = scene.rgb.add(glow.mul(this.bloom)).mul(this.exposure).toVar();

      // Keeps hues up to about 0.7, then rolls off and lets very bright light turn white.
      const peak = max(color.r, max(color.g, color.b)).toVar();
      const start = float(0.68);
      const d = float(1).sub(start);
      // Clamped, so the unused branch below cannot divide by zero and poison the mix.
      const rolled = float(1)
        .sub(d.mul(d).div(max(peak, start).add(d).sub(start)))
        .toVar();
      const compressed = color.mul(rolled.div(max(peak, 1e-4)));
      const white = float(1).sub(float(1).div(peak.sub(rolled).max(0).mul(0.3).add(1)));
      color.assign(mix(color, mix(compressed, vec3(rolled), white), peak.greaterThan(start).select(1, 0)));

      const border = min(at, at.oneMinus());
      const soft = smoothstep(vec2(0), max(this.feather, vec2(1e-5)), border);
      const window = soft.x.mul(soft.y).toVar();

      const encoded = vec3(sRGBTransferOETF(color) as V3).toVar();
      // Interleaved gradient noise, one step of an 8-bit channel: dark gradients stay smooth.
      const noise = screenCoordinate.x
        .mul(0.06711056)
        .add(screenCoordinate.y.mul(0.00583715))
        .fract()
        .mul(52.9829189)
        .fract();
      const lit = max(encoded.r, max(encoded.g, encoded.b)).toVar();
      encoded.addAssign(
        noise
          .sub(0.5)
          .div(255)
          .mul(smoothstep(0, 0.012, lit)),
      );
      const out = encoded.clamp(0, 1).mul(window).toVar();
      return vec4(out, max(scene.a.mul(window), max(out.r, max(out.g, out.b))));
    })();
  }
}

function target(name: string): RenderTarget {
  const t = new RenderTarget(1, 1, {
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
  });
  t.texture.name = name;
  return t;
}

function pass(node: ReturnType<typeof vec4>): NodeMaterial {
  const material = new NodeMaterial();
  material.name = "globe bloom";
  material.fragmentNode = node;
  material.blending = NoBlending;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  return material;
}

/** Thirteen taps in five overlapping groups. The first pass weights them so one hot pixel cannot flicker. */
function downsample(source: Texture, texel: V2, first: boolean) {
  return Fn(() => {
    const tap = (x: number, y: number): V3 =>
      texture(source, uv().add(vec2(x, y).mul(texel)))
        .rgb.max(0)
        .min(48);
    const a = tap(-2, 2).toVar();
    const b = tap(0, 2).toVar();
    const c = tap(2, 2).toVar();
    const d = tap(-2, 0).toVar();
    const e = tap(0, 0).toVar();
    const f = tap(2, 0).toVar();
    const g = tap(-2, -2).toVar();
    const h = tap(0, -2).toVar();
    const i = tap(2, -2).toVar();
    const j = tap(-1, 1).toVar();
    const k = tap(1, 1).toVar();
    const l = tap(-1, -1).toVar();
    const m = tap(1, -1).toVar();
    if (!first) {
      return vec4(
        e
          .mul(0.125)
          .add(a.add(c).add(g).add(i).mul(0.03125))
          .add(b.add(d).add(f).add(h).mul(0.0625))
          .add(j.add(k).add(l).add(m).mul(0.125)),
        1,
      );
    }
    const groups: [V3, number][] = [
      [j.add(k).add(l).add(m), 0.5],
      [a.add(b).add(d).add(e), 0.125],
      [b.add(c).add(e).add(f), 0.125],
      [d.add(e).add(g).add(h), 0.125],
      [e.add(f).add(h).add(i), 0.125],
    ];
    const sum = vec3(0).toVar();
    const weight = float(0).toVar();
    for (const [taps, share] of groups) {
      const mean = taps.mul(0.25).toVar();
      const light = max(mean.r, max(mean.g, mean.b)).toVar();
      const w = float(share).div(light.add(1)).toVar();
      // Only what is brighter than the planet itself blooms, with a soft knee.
      sum.addAssign(mean.mul(smoothstep(0.12, 0.95, light)).mul(w));
      weight.addAssign(w);
    }
    return vec4(sum.div(weight), 1);
  })();
}

/** This level plus a tent-filtered, wider copy of everything below it. */
function upsample(detail: Texture, wider: Texture, texel: V2, spread: number) {
  return Fn(() => {
    const tap = (x: number, y: number): V3 => texture(wider, uv().add(vec2(x, y).mul(texel))).rgb;
    const tent = tap(0, 0)
      .mul(4)
      .add(tap(-1, 0).add(tap(1, 0)).add(tap(0, 1)).add(tap(0, -1)).mul(2))
      .add(tap(-1, -1).add(tap(1, -1)).add(tap(-1, 1)).add(tap(1, 1)))
      .div(16);
    return vec4(mix(texture(detail, uv()).rgb, tent, spread), 1);
  })();
}
