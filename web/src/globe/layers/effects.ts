/**
 * The marks a block event leaves: payout arcs, rings on the surface, beams rising from it and glints.
 *
 * Every mark lives in a small fixed pool and is written once, with the moment it starts. The vertex
 * shaders work out the rest from the time, so nothing is updated per frame and marks can be scheduled
 * ahead. When a pool is full the oldest mark gives way.
 */
import {
  attribute,
  cross,
  dot,
  exp,
  Fn,
  float,
  fwidth,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  sin,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  BufferAttribute,
  type Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  type NodeMaterial,
} from "three/webgpu";
import type { Vec3 } from "../lattice";
import {
  type F,
  type Frame,
  hash,
  hexagon,
  lightMaterial,
  offsetPixels,
  ramp,
  throughGlass,
  toClip,
  type V3,
} from "../shading";
import { quadGeometry } from "./quad";

const ARCS = 24;
const RINGS = 48;
const BEAMS = 72;
const GLINTS = 48;
const ARC_STEPS = 96;
const ARC_EMBERS = 44;
const BEAM_EMBERS = 14;

export interface ArcMark {
  from: Vec3;
  to: Vec3;
  color: Color;
  at: number;
  duration: number;
  /** height of the arc's middle above the straight path, planet radii */
  lift: number;
  weight: number;
  /** seconds the trace stays after the head arrives */
  linger: number;
}

export interface RingMark {
  at: Vec3;
  start: number;
  duration: number;
  color: Color;
  strength: number;
  /** radii in planet radii; the ring grows from the first to the second */
  radius: readonly [number, number];
  hex: boolean;
  /** bearing of the hexagon */
  turn: number;
}

export interface BeamMark {
  at: Vec3;
  start: number;
  duration: number;
  color: Color;
  strength: number;
  height: number;
  /** in marks, see `Frame` */
  width: number;
  /** share of the pool's rising sparks to show, 0..1 */
  embers: number;
}

export interface GlintMark {
  at: Vec3;
  start: number;
  duration: number;
  color: Color;
  strength: number;
  /** in marks, see `Frame` */
  size: number;
}

/** A ring buffer of instances shared by one or more meshes. */
class Pool {
  readonly attributes: Record<string, InstancedBufferAttribute> = {};
  readonly meshes: Mesh[] = [];
  private readonly ends: Float64Array;
  private readonly size: number;
  private next = 0;
  private used = 0;
  private dirty = false;

  constructor(size: number, fields: readonly string[]) {
    this.size = size;
    this.ends = new Float64Array(size).fill(-1);
    for (const field of fields) {
      const a = new InstancedBufferAttribute(new Float32Array(size * 4), 4);
      a.setUsage(DynamicDrawUsage);
      this.attributes[field] = a;
    }
  }

  mesh(geometry: InstancedBufferGeometry, material: NodeMaterial, order: number): Mesh {
    for (const [name, a] of Object.entries(this.attributes)) geometry.setAttribute(name, a);
    geometry.instanceCount = this.size;
    const mesh = new Mesh(geometry, material);
    mesh.name = material.name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    this.meshes.push(mesh);
    return mesh;
  }

  /** `values` holds four numbers per field, in order. */
  push(end: number, values: readonly number[]): void {
    const slot = this.next;
    this.next = (slot + 1) % this.size;
    this.used = Math.max(this.used, slot + 1);
    this.ends[slot] = end;
    let at = 0;
    for (const a of Object.values(this.attributes)) {
      a.setXYZW(slot, values[at]!, values[at + 1]!, values[at + 2]!, values[at + 3]!);
      at += 4;
    }
    this.dirty = true;
  }

  /** Uploads what changed and hides the meshes once nothing in the pool is alive. */
  update(time: number): boolean {
    let alive = false;
    for (let n = 0; n < this.used; n++) {
      if (this.ends[n]! > time) {
        alive = true;
        break;
      }
    }
    if (!alive && !this.dirty) {
      this.next = 0;
      this.used = 0;
    }
    for (const mesh of this.meshes) {
      mesh.visible = alive;
      (mesh.geometry as InstancedBufferGeometry).instanceCount = this.used;
    }
    if (this.dirty) for (const a of Object.values(this.attributes)) a.needsUpdate = true;
    this.dirty = false;
    return alive;
  }

  /** Moves the start times (the w of the first field) when the engine clock is rebased. */
  shift(by: number): void {
    const first = Object.values(this.attributes)[0]!;
    for (let n = 0; n < this.used; n++) {
      first.setW(n, first.getW(n) + by);
      this.ends[n]! += by;
    }
    this.dirty = true;
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.geometry.dispose();
      (mesh.material as NodeMaterial).dispose();
    }
  }
}

export interface EffectsLayer {
  meshes: Mesh[];
  arc(mark: ArcMark): void;
  ring(mark: RingMark): void;
  beam(mark: BeamMark): void;
  glint(mark: GlintMark): void;
  /** returns whether anything is still playing */
  update(time: number): boolean;
  /** still marks: they fade in and out in place instead of travelling */
  still: { value: number };
  shiftTime(by: number): void;
  dispose(): void;
}

/** Eases a payout from its producer to its payee. Shared by the trace, its head and its embers. */
export const travel = (t: F): F => {
  const x = t.clamp(0, 1).toVar();
  return mix(x, x.mul(x).mul(float(3).sub(x.mul(2))), 0.75);
};

/** Point on an arc: along the great circle, lifted off the surface. */
const arcPoint = /*@__PURE__*/ Fn(([from, to, lift, s]: [V3, V3, F, F]) => {
  const ra = length(from).toVar();
  const rb = length(to).toVar();
  const a = from.div(ra).toVar();
  const b = to.div(rb).toVar();
  const angle = max(dot(a, b).clamp(-0.99995, 0.99995).acos(), 0.004).toVar();
  const along = a
    .mul(sin(angle.mul(s.oneMinus())))
    .add(b.mul(sin(angle.mul(s))))
    .div(sin(angle));
  const rise = max(s.mul(s.oneMinus()).mul(4), 0).pow(0.72);
  return normalize(along).mul(mix(ra, rb, s).add(lift.mul(rise)));
});

export function createEffects(frame: Frame): EffectsLayer {
  const still = uniform(0);
  const arcs = new Pool(ARCS, ["aFrom", "aTo", "aTint", "aShape"]);
  const rings = new Pool(RINGS, ["aAt", "aTint", "aShape"]);
  const beams = new Pool(BEAMS, ["aAt", "aTint", "aShape"]);
  const glints = new Pool(GLINTS, ["aAt", "aTint", "aShape"]);

  arcs.mesh(ribbonGeometry(), arcTrace(frame, still), 60);
  arcs.mesh(emberGeometry(ARC_EMBERS), arcEmbers(frame, still), 61);
  arcs.mesh(quadGeometry(new InstancedBufferGeometry()), arcHeads(frame, still), 62);
  rings.mesh(quadGeometry(new InstancedBufferGeometry()), ringMaterial(frame, still), 45);
  beams.mesh(quadGeometry(new InstancedBufferGeometry()), beamMaterial(frame, still), 55);
  beams.mesh(emberGeometry(BEAM_EMBERS), beamEmbers(frame, still), 56);
  glints.mesh(quadGeometry(new InstancedBufferGeometry()), glintMaterial(frame), 65);

  const pools = [arcs, rings, beams, glints];
  return {
    meshes: pools.flatMap((pool) => pool.meshes),
    still,
    arc: (m) =>
      arcs.push(m.at + m.duration + m.linger + 1, [
        ...[m.from[0], m.from[1], m.from[2], m.at],
        ...[m.to[0], m.to[1], m.to[2], m.duration],
        ...[m.color.r, m.color.g, m.color.b, m.weight],
        ...[m.lift, Math.random(), m.linger, 0],
      ]),
    ring: (m) =>
      rings.push(m.start + m.duration, [
        ...[m.at[0], m.at[1], m.at[2], m.start],
        ...[m.color.r * m.strength, m.color.g * m.strength, m.color.b * m.strength, m.duration],
        ...[m.radius[0], m.radius[1], m.hex ? 1 : 0, m.turn],
      ]),
    beam: (m) =>
      beams.push(m.start + m.duration, [
        ...[m.at[0], m.at[1], m.at[2], m.start],
        ...[m.color.r * m.strength, m.color.g * m.strength, m.color.b * m.strength, m.duration],
        ...[m.height, m.width, m.embers, Math.random()],
      ]),
    glint: (m) =>
      glints.push(m.start + m.duration, [
        ...[m.at[0], m.at[1], m.at[2], m.start],
        ...[m.color.r * m.strength, m.color.g * m.strength, m.color.b * m.strength, m.duration],
        ...[m.size, Math.random(), 0, 0],
      ]),
    update(time) {
      let alive = false;
      for (const pool of pools) alive = pool.update(time) || alive;
      return alive;
    },
    shiftTime(by) {
      for (const pool of pools) pool.shift(by);
    },
    dispose() {
      for (const pool of pools) pool.dispose();
    },
  };
}

/** Head and tail of an arc at this moment, and how much of its trace is left. */
function arcState(frame: Frame, still: F) {
  const from = attribute("aFrom", "vec4");
  const to = attribute("aTo", "vec4");
  const tint = attribute("aTint", "vec4");
  const shape = attribute("aShape", "vec4");
  const age = frame.time.sub(from.w).toVar();
  const t = age.div(to.w).toVar();
  const head = mix(travel(t), 1, still).toVar();
  const after = age.sub(to.w).toVar();
  const left = ramp(shape.z, 0, after).toVar();
  const begun = ramp(-0.02, 0.06, age);
  const show = mix(begun, ramp(0, 0.5, age), still)
    .mul(left)
    .toVar();
  return { from, to, tint, shape, age, t, head, after, left, show };
}

function arcTrace(frame: Frame, still: F): NodeMaterial {
  const vAt = varyingProperty("vec4", "vArcAt");
  const vColor = varyingProperty("vec4", "vArcColor");
  const vRange = varyingProperty("vec4", "vArcRange");
  const material = lightMaterial();
  material.name = "payout arcs";
  material.vertexNode = Fn(() => {
    const a = arcState(frame, still);
    const s = positionGeometry.x.toVar();
    const p = arcPoint(a.from.xyz, a.to.xyz, a.shape.x, s).toVar();
    const q = arcPoint(a.from.xyz, a.to.xyz, a.shape.x, s.add(0.004)).toVar();
    const clip = toClip(p).toVar();
    const next = toClip(q).toVar();
    const run = next.xy.div(next.w).sub(clip.xy.div(clip.w)).mul(frame.size).toVar();
    const direction = run.div(max(length(run), 1e-4)).toVar();
    const reach = a.tint.w.mul(8.5).mul(frame.mark).toVar();
    const across = vec2(direction.y.negate(), direction.x).mul(positionGeometry.y).mul(reach);
    vAt.assign(vec4(s, positionGeometry.y, throughGlass(p, frame), reach));
    vColor.assign(vec4(a.tint.xyz, a.show));
    vRange.assign(
      vec4(
        a.head,
        a.head.sub(0.4).add(ramp(0, 1, a.after.div(max(a.shape.z.mul(0.55), 0.1))).mul(0.4)),
        a.left,
        a.tint.w,
      ),
    );
    return offsetPixels(clip, across, frame);
  })();
  material.fragmentNode = Fn(() => {
    const s = vAt.x;
    const pixels = vAt.y.abs().mul(vAt.w).div(frame.mark).toVar();
    const thin = exp(pixels.mul(pixels).div(vRange.w.mul(vRange.w)).mul(-0.62));
    const soft = exp(pixels.div(vRange.w).mul(-0.62)).sub(0.006).max(0);
    const drawn = ramp(vRange.x.add(0.002), vRange.x.sub(0.002), s).toVar();
    const comet = ramp(vRange.y, vRange.x, s).max(0).pow(2.2).mul(drawn).mul(still.oneMinus()).toVar();
    const trace = drawn.mul(0.2).add(still.mul(0.3));
    const guide = ramp(0.32, 0.5, s.mul(70).fract().sub(0.5).abs()).mul(drawn.oneMinus()).mul(0.075);
    const color = vColor.xyz;
    const light = color.mul(thin.mul(trace.add(comet.mul(1.25)).add(guide))).toVar();
    light.addAssign(mix(color, vec3(1), 0.55).mul(thin).mul(comet.pow(3)).mul(1.7));
    light.addAssign(color.mul(soft).mul(comet.mul(0.34).add(trace.mul(0.1))));
    return vec4(light.mul(vColor.w).mul(vAt.z), 0);
  })();
  return material;
}

function arcHeads(frame: Frame, still: F): NodeMaterial {
  const vQ = varyingProperty("vec2", "vHeadQ");
  const vColor = varyingProperty("vec4", "vHeadColor");
  const material = lightMaterial();
  material.name = "payout heads";
  material.vertexNode = Fn(() => {
    const a = arcState(frame, still);
    const p = arcPoint(a.from.xyz, a.to.xyz, a.shape.x, a.head).toVar();
    const flying = ramp(0, 0.05, a.t)
      .mul(ramp(1.05, 0.985, a.t))
      .mul(still.oneMinus())
      .toVar();
    const size = a.tint.w
      .mul(15)
      .mul(frame.mark)
      .mul(ramp(0, 0.02, flying));
    vQ.assign(positionGeometry.xy);
    vColor.assign(vec4(a.tint.xyz, flying.mul(throughGlass(p, frame))));
    return offsetPixels(toClip(p), positionGeometry.xy.mul(size), frame);
  })();
  material.fragmentNode = Fn(() => {
    const r = length(vQ).toVar();
    const core = exp(r.mul(r).mul(-70));
    const halo = exp(r.mul(-6.5)).sub(0.0016).max(0);
    const color = vColor.xyz;
    return vec4(mix(color, vec3(1), 0.8).mul(core).mul(5).add(color.mul(halo).mul(1.5)).mul(vColor.w), 0);
  })();
  return material;
}

function arcEmbers(frame: Frame, still: F): NodeMaterial {
  const vQ = varyingProperty("vec2", "vEmberQ");
  const vColor = varyingProperty("vec3", "vEmberColor");
  const material = lightMaterial();
  material.name = "payout embers";
  material.vertexNode = Fn(() => {
    const a = arcState(frame, still);
    const seed = positionGeometry.z.add(a.shape.y.mul(61)).toVar();
    // Shed by the passing head, then left behind to drift and cool.
    const shed = hash(seed).toVar();
    const age = a.age.sub(shed.mul(a.to.w)).toVar();
    const life = hash(seed.add(3.1)).mul(0.75).add(0.35).toVar();
    const t = age.div(life).toVar();
    const alive = ramp(0, 0.04, t)
      .mul(ramp(1, 0.25, t))
      .mul(still.oneMinus())
      .toVar();
    const s = travel(shed).toVar();
    const p = arcPoint(a.from.xyz, a.to.xyz, a.shape.x, s).toVar();
    const drift = vec3(hash(seed.add(7.7)), hash(seed.add(9.2)), hash(seed.add(1.3))).sub(0.5);
    const fall = normalize(p).mul(-0.012).mul(t.mul(t));
    p.addAssign(drift.mul(0.055).mul(a.tint.w).mul(t.clamp(0, 1).sqrt()).add(fall));
    const size = hash(seed.add(4.4)).mul(1.1).add(0.8).mul(frame.mark).mul(alive.greaterThan(0).select(2.2, 0));
    vQ.assign(positionGeometry.xy);
    vColor.assign(
      mix(a.tint.xyz, vec3(1), ramp(0.4, 0, t).mul(0.6))
        .mul(alive)
        .mul(1.5)
        .mul(throughGlass(p, frame)),
    );
    return offsetPixels(toClip(p), positionGeometry.xy.mul(size), frame);
  })();
  material.fragmentNode = Fn(() => {
    const r = length(vQ);
    return vec4(vColor.mul(exp(r.mul(r).mul(-4.5)).sub(0.011).max(0)), 0);
  })();
  return material;
}

function ringMaterial(frame: Frame, still: F): NodeMaterial {
  const vQ = varyingProperty("vec4", "vRingQ");
  const vColor = varyingProperty("vec4", "vRingColor");
  const material = lightMaterial();
  material.name = "rings";
  material.vertexNode = Fn(() => {
    const at = attribute("aAt", "vec4");
    const tint = attribute("aTint", "vec4");
    const shape = attribute("aShape", "vec4");
    const t = frame.time.sub(at.w).div(tint.w).toVar();
    const x = t.clamp(0, 1).toVar();
    const grown = mix(float(1).sub(x.oneMinus().pow(3)), 0.62, still).toVar();
    const radius = mix(shape.x, shape.y, grown).toVar();
    const alive = t.greaterThan(0).and(t.lessThan(1)).select(1, 0);
    const n = normalize(at.xyz).toVar();
    const east = normalize(vec3(n.z, 0, n.x.negate())).toVar();
    const north = cross(n, east).toVar();
    const right = east.mul(shape.w.cos()).add(north.mul(shape.w.sin())).toVar();
    const up = cross(n, right).toVar();
    const q = positionGeometry.xy.mul(1.45).toVar();
    // Rings lie on the planet, so they bend with it.
    const flat = right.mul(q.x).add(up.mul(q.y)).mul(radius).mul(alive).toVar();
    const p = normalize(n.add(flat)).mul(1.0025).toVar();
    const fade = mix(x.oneMinus().pow(1.6), sin(x.mul(Math.PI)), still);
    vQ.assign(vec4(q, shape.z, 0));
    vColor.assign(vec4(tint.xyz, fade.mul(throughGlass(p, frame)).mul(alive)));
    return toClip(p);
  })();
  material.fragmentNode = Fn(() => {
    const d = mix(length(vQ.xy), hexagon(vQ.xy), vQ.z).toVar();
    const pixel = max(fwidth(d), 1e-4).toVar();
    const line = ramp(frame.mark.mul(1.15).add(0.5), frame.mark.mul(0.25), d.sub(1).abs().div(pixel));
    const inside = ramp(1.02, 0.98, d);
    const wash = inside.mul(d.max(0).pow(5)).mul(0.24);
    const glow = exp(d.sub(1).abs().mul(-13))
      .mul(0.2)
      .mul(ramp(1.42, 1.1, d));
    return vec4(vColor.xyz.mul(line.add(wash).add(glow)).mul(vColor.w), 0);
  })();
  return material;
}

/** Turns a point on the surface and a height into a camera-facing column. */
function beamState(frame: Frame, still: F) {
  const at = attribute("aAt", "vec4");
  const tint = attribute("aTint", "vec4");
  const shape = attribute("aShape", "vec4");
  const age = frame.time.sub(at.w).toVar();
  const t = age.div(tint.w).toVar();
  const alive = t.greaterThan(0).and(t.lessThan(1)).select(1, 0).toVar();
  const rise = mix(float(1).sub(exp(age.max(0).mul(-7.5))), 1, still).toVar();
  const fade = mix(ramp(1, 0.22, t), sin(t.clamp(0, 1).mul(Math.PI)), still).toVar();
  return { at, tint, shape, age, t, alive, rise, fade, up: normalize(at.xyz) };
}

function beamMaterial(frame: Frame, still: F): NodeMaterial {
  const vQ = varyingProperty("vec4", "vBeamQ");
  const vColor = varyingProperty("vec4", "vBeamColor");
  const material = lightMaterial();
  material.name = "beams";
  material.vertexNode = Fn(() => {
    const b = beamState(frame, still);
    const v = positionGeometry.y.mul(0.5).add(0.5).toVar();
    const p = b.at.xyz.add(b.up.mul(v.mul(b.shape.x).mul(b.rise))).toVar();
    const base = toClip(b.at.xyz).toVar();
    const tip = toClip(b.at.xyz.add(b.up.mul(b.shape.x))).toVar();
    const run = tip.xy.div(tip.w).sub(base.xy.div(base.w)).mul(frame.size).toVar();
    const direction = run.div(max(length(run), 1e-3)).toVar();
    const reach = b.shape.y.mul(5).mul(frame.mark).mul(b.alive).toVar();
    const across = vec2(direction.y.negate(), direction.x).mul(positionGeometry.x).mul(reach);
    vQ.assign(vec4(positionGeometry.x.mul(5), v, b.age, b.shape.w));
    vColor.assign(vec4(b.tint.xyz, b.fade.mul(throughGlass(p, frame)).mul(b.alive)));
    return offsetPixels(toClip(p), across, frame);
  })();
  material.fragmentNode = Fn(() => {
    const x = vQ.x.abs().toVar();
    const v = vQ.y.clamp(0, 1).toVar();
    const taper = float(1).sub(v.mul(0.55)).toVar();
    const core = exp(x.div(taper).pow2().mul(-3.2)).toVar();
    const halo = exp(x.mul(-1.25)).sub(0.002).max(0);
    const up = v.oneMinus().toVar();
    const flow = sin(v.mul(30).sub(vQ.z.mul(24)).add(vQ.w.mul(20)))
      .mul(0.5)
      .add(0.5)
      .mul(still.oneMinus());
    const strength = up.mul(0.8).add(up.pow(4).mul(0.7)).mul(flow.mul(0.25).add(0.88));
    const light = mix(vColor.xyz, vec3(1), core.mul(up).mul(0.4)).mul(core).mul(strength).mul(2.1).toVar();
    light.addAssign(vColor.xyz.mul(halo).mul(up.pow(1.7)).mul(0.5));
    return vec4(light.mul(vColor.w), 0);
  })();
  return material;
}

function beamEmbers(frame: Frame, still: F): NodeMaterial {
  const vQ = varyingProperty("vec2", "vSparkQ");
  const vColor = varyingProperty("vec3", "vSparkColor");
  const material = lightMaterial();
  material.name = "beam embers";
  material.vertexNode = Fn(() => {
    const b = beamState(frame, still);
    const seed = positionGeometry.z.add(b.shape.w.mul(83)).toVar();
    const wanted = b.shape.z.greaterThan(hash(seed.add(2.2)).add(0.001)).select(1, 0);
    const delay = hash(seed).mul(0.35);
    const t = b.t
      .sub(delay)
      .div(hash(seed.add(5.5)).mul(0.35).add(0.3))
      .toVar();
    const alive = ramp(0, 0.08, t)
      .mul(ramp(1, 0.35, t))
      .mul(still.oneMinus())
      .mul(wanted)
      .toVar();
    const east = normalize(vec3(b.up.z, 0, b.up.x.negate())).toVar();
    const north = cross(b.up, east);
    const turn = hash(seed.add(8.8))
      .mul(Math.PI * 2)
      .add(t.mul(1.4))
      .toVar();
    const out = hash(seed.add(1.1)).mul(0.03).add(0.004).mul(t.clamp(0, 1).sqrt());
    const climb = float(1)
      .sub(t.clamp(0, 1).oneMinus().pow(2))
      .mul(hash(seed.add(6.6)).mul(0.65).add(0.45));
    const p = b.at.xyz
      .add(b.up.mul(climb.mul(b.shape.x)))
      .add(east.mul(turn.cos()).add(north.mul(turn.sin())).mul(out))
      .toVar();
    const size = hash(seed.add(4.4)).mul(0.9).add(0.9).mul(frame.mark).mul(alive.greaterThan(0).select(2.2, 0));
    vQ.assign(positionGeometry.xy);
    vColor.assign(mix(b.tint.xyz, vec3(1), 0.35).mul(alive).mul(1.4).mul(throughGlass(p, frame)));
    return offsetPixels(toClip(p), positionGeometry.xy.mul(size), frame);
  })();
  material.fragmentNode = Fn(() => {
    const r = length(vQ);
    return vec4(vColor.mul(exp(r.mul(r).mul(-4.5)).sub(0.011).max(0)), 0);
  })();
  return material;
}

function glintMaterial(frame: Frame): NodeMaterial {
  const vQ = varyingProperty("vec2", "vGlintQ");
  const vColor = varyingProperty("vec4", "vGlintColor");
  const material = lightMaterial();
  material.name = "glints";
  material.vertexNode = Fn(() => {
    const at = attribute("aAt", "vec4");
    const tint = attribute("aTint", "vec4");
    const shape = attribute("aShape", "vec4");
    const t = frame.time.sub(at.w).div(tint.w).toVar();
    const x = t.clamp(0, 1).toVar();
    const swell = ramp(0, 0.07, x).mul(x.oneMinus().pow(2.4)).toVar();
    const alive = t.greaterThan(0).and(t.lessThan(1)).select(1, 0);
    const size = shape.x.mul(frame.mark).mul(swell.mul(0.55).add(0.45)).mul(alive);
    vQ.assign(positionGeometry.xy);
    vColor.assign(vec4(tint.xyz, swell.mul(throughGlass(at.xyz, frame))));
    return offsetPixels(toClip(at.xyz), positionGeometry.xy.mul(size), frame);
  })();
  material.fragmentNode = Fn(() => {
    const r = length(vQ).toVar();
    const edge = ramp(1, 0.55, r);
    const core = exp(r.mul(r).mul(-190)).mul(6);
    const halo = exp(r.mul(-7)).mul(1.1);
    // A lens streak: long and thin sideways, short upright.
    const streak = exp(vQ.y.abs().mul(-60))
      .mul(exp(vQ.x.abs().mul(-4.2)))
      .mul(0.95);
    const spike = exp(vQ.x.abs().mul(-60))
      .mul(exp(vQ.y.abs().mul(-8.5)))
      .mul(0.55);
    const light = vec3(1)
      .mul(core)
      .add(vColor.xyz.mul(halo.add(streak).add(spike)));
    return vec4(light.mul(edge).mul(vColor.w), 0);
  })();
  return material;
}

/** A strip along an arc: x runs 0..1 along it, y is the side. */
function ribbonGeometry(): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  const position = new Float32Array((ARC_STEPS + 1) * 6);
  const index: number[] = [];
  for (let n = 0; n <= ARC_STEPS; n++) {
    // Denser at both ends, where the arc bends most.
    const x = n / ARC_STEPS;
    const s = x + Math.sin(2 * Math.PI * x) * -0.09;
    position.set([s, -1, 0, s, 1, 0], n * 6);
    if (n < ARC_STEPS) index.push(n * 2, n * 2 + 1, n * 2 + 2, n * 2 + 2, n * 2 + 1, n * 2 + 3);
  }
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

/** `count` quads per instance; z numbers them so each can go its own way. */
function emberGeometry(count: number): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  const position = new Float32Array(count * 12);
  const index: number[] = [];
  for (let n = 0; n < count; n++) {
    const z = n * 1.37 + 0.5;
    position.set([-1, -1, z, 1, -1, z, -1, 1, z, 1, 1, z], n * 12);
    const at = n * 4;
    index.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
  }
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}
