/**
 * FluxNodes. From afar each one is a point of light in its tier's colour; close in, a hexagonal chip in
 * its data centre's tower. Both are drawn from the same per-node data and cross-fade by size on screen.
 *
 * Hundreds of nodes can share a few pixels. Each point works out how crowded its tower is on screen
 * and dims to its share, so a tower is an even bar of light at any distance and never burns out.
 */
import {
  attribute,
  cameraPosition,
  cross,
  dot,
  exp,
  Fn,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  sqrt,
  uniform,
  varyingProperty,
  vec3,
  vec4,
} from "three/tsl";
import {
  BufferAttribute,
  type BufferGeometry,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
} from "three/webgpu";
import type { Palette } from "../palette";
import {
  coverMaterial,
  exposure,
  type F,
  type Frame,
  hexagon,
  offsetPixels,
  ramp,
  throughGlass,
  toClip,
  type V3,
} from "../shading";
import { COLUMN_PITCH, LAYER_PITCH, type Layout } from "../sites";
import { quadGeometry } from "./quad";

/** Side-to-side radius of a chip, planet radii. */
const CHIP = (COLUMN_PITCH / 2) * 0.86;
/** Points never get smaller than this (in marks, see `Frame`), by tier. */
const POINT = [0.95, 1.15, 1.4] as const;
/** How far in front of its chip a point is tested for depth: clear of its own tower, not of others. */
const LEAD = COLUMN_PITCH * 2.6;

export interface NodeLayer {
  meshes: Mesh[];
  setLayout(layout: Layout, previous: Layout | null, time: number): void;
  /** makes a node flash at a moment in engine time */
  spark(node: number, at: number, strength: number, linger: number): void;
  /** commits the sparks written since the last call */
  flush(): void;
  /** the nodes a highlight keeps lit, or null for all of them */
  setHeld(held: ReadonlySet<number> | null): void;
  /** 0..1 progress of the latest change of layout, and of the latest highlight */
  morph: { value: number };
  hold: { value: number };
  twinkle: { value: number };
  /** `pixels`: device pixels a chip's radius covers at the point the camera looks at */
  setCloseness(pixels: number): void;
  shiftTime(by: number): void;
  dispose(): void;
}

export function createNodes(frame: Frame, palette: Palette): NodeLayer {
  const morph = uniform(1);
  const hold = uniform(1);
  const twinkle = uniform(1);
  /** 0 points only, 1 chips only */
  const near = uniform(0);
  const tiers = [uniform(palette.cumulus), uniform(palette.nimbus), uniform(palette.stratus)] as const;
  const white = uniform(palette.blue200);
  const glass = uniform(palette.blue900);

  const aPos = attribute("aPos", "vec4");
  const aFrom = attribute("aFrom", "vec4");
  const aMeta = attribute("aMeta", "vec4");
  const aLive = attribute("aLive", "vec4");
  const aHold = attribute("aHold", "vec2");

  const byTier = (tier: F, a: V3, b: V3, c: V3): V3 =>
    mix(mix(a, b, ramp(0.25, 0.75, tier)), c, ramp(1.25, 1.75, tier));
  const tierColor = (tier: F) => byTier(tier, tiers[0].rgb, tiers[1].rgb, tiers[2].rgb);

  /** Position, arrival and light of a node, the same for points and chips. */
  const state = () => {
    const variety = aLive.w;
    const m = morph.mul(1.5).sub(variety.mul(0.5)).clamp(0, 1).toVar();
    const eased = m
      .mul(m)
      .mul(float(3).sub(m.mul(2)))
      .toVar();
    const place = mix(aFrom.xyz, aPos.xyz, eased).toVar();
    const grown = mix(aFrom.w, 1, eased).toVar();
    const age = frame.time.sub(aLive.x).toVar();
    const flash = ramp(0, 0.07, age)
      .mul(exp(age.max(0).div(max(aLive.z, 0.05)).negate()))
      .mul(aLive.y)
      .toVar();
    const held = mix(aHold.x, aHold.y, hold).toVar();
    const kept = mix(1, mix(0.07, 1.5, held), frame.hush).toVar();
    return { variety, place, grown, flash, held, kept };
  };

  // Points of light.
  const vQ = varyingProperty("vec2", "vPointQ");
  const vCore = varyingProperty("vec3", "vPointCore");
  const vHalo = varyingProperty("vec3", "vPointHalo");
  const vCover = varyingProperty("float", "vPointCover");
  // Cores cover each other and only halos add up. Added together, the three tier colours make white,
  // and a city full of small sites would lose them all.
  const points = coverMaterial();
  points.name = "nodes";
  // Chips are the only thing in the depth buffer, so this hides the lights of a tower behind another.
  points.depthTest = true;
  points.vertexNode = Fn(() => {
    const s = state();
    const tier = aMeta.x;
    const chosen = s.held.mul(frame.hush).toVar();
    const toCamera = cameraPosition.sub(s.place).toVar();
    const away = length(toCamera).toVar();
    // Moving along the line of sight changes the depth alone. Highlighted nodes come all the way forward.
    const ahead = toClip(s.place.add(toCamera.div(away).mul(mix(LEAD, away.mul(0.6), chosen))));
    const seen = toClip(s.place).toVar();
    const clip = vec4(seen.xy, ahead.z.div(ahead.w).mul(seen.w), seen.w).toVar();
    const perUnit = frame.scale.div(max(clip.w, 0.01)).toVar();
    const least = float(POINT[0])
      .add(ramp(0.25, 0.75, tier).mul(POINT[1] - POINT[0]))
      .add(ramp(1.25, 1.75, tier).mul(POINT[2] - POINT[1]))
      .mul(frame.mark);
    const physical = perUnit.mul(CHIP);
    const core = max(least, physical.mul(0.9)).toVar();

    // How many points fall on each pixel of the tower at this height: the chips of a layer over the
    // strip it covers on screen, which shrinks to nothing when the tower is seen from straight above.
    const n = normalize(s.place).toVar();
    const facing = dot(n, toCamera.div(away));
    const side = sqrt(max(float(1).sub(facing.mul(facing)), 0));
    const wide = aMeta.z.mul(2).mul(perUnit).add(core.mul(1.7)).toVar();
    const layers = aMeta.w.div(LAYER_PITCH).add(1);
    const strip = max(perUnit.mul(LAYER_PITCH).mul(side), wide.mul(0.8).div(layers));
    const crowd = aMeta.y.mul(core.mul(core)).mul(1.9).div(wide.mul(strip));
    const share = float(1)
      .div(max(crowd.mul(1.05), 1))
      .toVar();

    const visible = throughGlass(s.place, frame).toVar();
    const lively = float(1).add(
      frame.time.mul(s.variety.mul(0.9).add(0.35)).add(s.variety.mul(39)).sin().mul(0.13).mul(twinkle),
    );
    const grow = float(1).add(s.flash.mul(1.15)).add(chosen.mul(0.6)).toVar();
    const reach = 4.2;
    const size = core.mul(grow).mul(reach).mul(s.grown);

    const color = tierColor(tier).toVar();
    // A highlighted node keeps its full light even deep inside a tower.
    const dim = s.kept.mul(visible).mul(near.oneMinus().mul(0.93).add(0.07)).toVar();
    const rest = mix(share, 1, chosen).mul(lively).mul(dim).toVar();
    // Many thin layers of light build up to one solid one, never to more.
    const cover = float(1)
      .sub(exp(mix(share, 1, chosen).mul(-3)))
      .toVar();
    vCover.assign(cover.mul(dim).min(1));
    const flashing = s.flash.mul(visible.mul(0.92).add(0.08));
    vCore.assign(
      mix(color, white, 0.12)
        .mul(cover.mul(dim).mul(lively).mul(1.3))
        .add(mix(color, vec3(1), 0.55).mul(flashing.mul(2.6))),
    );
    vHalo.assign(color.mul(rest.mul(0.12).add(flashing.mul(0.75)).add(chosen.mul(visible).mul(0.42))));
    vQ.assign(positionGeometry.xy.mul(reach));
    return offsetPixels(clip, positionGeometry.xy.mul(size), frame);
  })();
  points.fragmentNode = Fn(() => {
    const r = length(vQ).toVar();
    const aa = max(fwidth(r), 0.02);
    const core = ramp(float(1).add(aa.mul(0.6)), float(1).sub(aa.mul(0.9)), r);
    const halo = exp(r.mul(r).mul(-0.42)).sub(0.0006).max(0);
    return vec4(vCore.mul(core).add(vHalo.mul(halo)), vCover.mul(core));
  })();

  // Chips.
  const vFace = varyingProperty("vec4", "vChipFace");
  const vNormal = varyingProperty("vec3", "vChipNormal");
  const vTint = varyingProperty("vec4", "vChipTint");
  const vMark = varyingProperty("vec3", "vChipMark");
  const chips = coverMaterial();
  chips.name = "node chips";
  chips.depthTest = true;
  chips.depthWrite = true;
  chips.vertexNode = Fn(() => {
    const s = state();
    const n = normalize(s.place).toVar();
    const east = normalize(vec3(n.z, 0, n.x.negate())).toVar();
    const north = cross(n, east).toVar();
    const right = east.mul(aPos.w.cos()).add(north.mul(aPos.w.sin())).toVar();
    const up = cross(n, right).toVar();
    const open = exposure(s.place).toVar();
    const size = s.grown
      .mul(ramp(0.0, 0.05, open))
      .mul(ramp(0.02, 0.2, near))
      .toVar();
    const local = positionGeometry;
    const world = s.place
      .add(right.mul(local.x).add(up.mul(local.y)).mul(CHIP).mul(size))
      .add(
        n
          .mul(local.z)
          .mul(LAYER_PITCH * 0.76)
          .mul(size),
      )
      .toVar();
    const facing = attribute("aNormal", "vec3");
    vNormal.assign(right.mul(facing.x).add(up.mul(facing.y)).add(n.mul(facing.z)));
    vFace.assign(attribute("aFace", "vec4"));
    const tier = aMeta.x;
    vTint.assign(vec4(tierColor(tier).mul(s.kept), open.mul(ramp(0.02, 0.35, near))));
    vMark.assign(vec3(tier, s.flash, s.held.mul(frame.hush)));
    return toClip(world);
  })();
  chips.fragmentNode = Fn(() => {
    const top = vFace.w;
    const q = vFace.xy.toVar();
    // Sides: distance to the four edges of the panel. Top: distance to the hexagon's rim.
    const sideX = float(1).sub(q.x.abs());
    const sideY = float(1).sub(q.y.abs()).mul(0.95);
    const rim = float(1).sub(hexagon(q));
    // Clamped: with multisampling a face seen edge-on is shaded outside its corners, where the glow
    // below would overflow.
    const edge = mix(min(sideX, sideY), rim, top).clamp(0, 1).toVar();
    const pixel = max(fwidth(edge), 0.004).toVar();
    const wire = ramp(pixel.mul(1.9), pixel.mul(0.6), edge).toVar();
    const glow = exp(edge.mul(-7)).toVar();

    // The mark on top tells the tier apart without colour: a dot, a ring, or both.
    const r = length(q).toVar();
    const spread = max(fwidth(r), 0.004);
    const dotMark = ramp(float(0.17).add(spread), float(0.17).sub(spread), r);
    const ringMark = ramp(float(0.075).add(spread), float(0.075).sub(spread), r.sub(0.45).abs());
    const isNimbus = ramp(0.25, 0.75, vMark.x).mul(ramp(1.75, 1.25, vMark.x));
    const isStratus = ramp(1.25, 1.75, vMark.x);
    const mark = max(dotMark.mul(isNimbus.oneMinus()), ringMark.mul(max(isNimbus, isStratus))).mul(top);

    const n = normalize(vNormal);
    const light = dot(n, frame.key).mul(0.5).add(0.5);
    const tint = vTint.xyz.toVar();
    const shade = light.mul(light).mul(0.8).add(0.2).toVar();
    const color = glass.mul(shade.mul(0.6)).toVar();
    color.addAssign(tint.mul(shade).mul(mix(0.07, 0.2, top)));
    color.addAssign(
      tint.mul(
        glow
          .mul(0.13)
          .mul(shade)
          .add(wire.mul(shade.mul(0.6).add(0.4)).mul(mix(0.5, 0.92, top))),
      ),
    );
    color.addAssign(tint.mul(mark.mul(0.9)));
    color.addAssign(mix(tint, vec3(1), 0.6).mul(vMark.y.mul(wire.mul(1.6).add(0.55))));
    color.addAssign(mix(tint, vec3(1), 0.45).mul(vMark.z.mul(wire.mul(1.1).add(mark.mul(0.5)).add(0.45))));
    return vec4(color, 1).mul(vTint.w);
  })();

  let capacity = 0;
  let count = 0;
  let pos: InstancedBufferAttribute;
  let from: InstancedBufferAttribute;
  let meta: InstancedBufferAttribute;
  let live: InstancedBufferAttribute;
  let held: InstancedBufferAttribute;
  let pointGeometry: InstancedBufferGeometry | null = null;
  let chipGeometry: InstancedBufferGeometry | null = null;
  const pointMesh = new Mesh(quadGeometry(new InstancedBufferGeometry()) as BufferGeometry, points);
  const chipMesh = new Mesh(chipShape(new InstancedBufferGeometry()) as BufferGeometry, chips);
  pointMesh.name = "nodes";
  chipMesh.name = "node chips";
  pointMesh.renderOrder = 50;
  chipMesh.renderOrder = 40;
  for (const mesh of [pointMesh, chipMesh]) {
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
  }
  allocate(4096);

  function allocate(size: number): void {
    capacity = size;
    const make = (width: number) => {
      const a = new InstancedBufferAttribute(new Float32Array(size * width), width);
      a.setUsage(DynamicDrawUsage);
      return a;
    };
    pos = make(4);
    from = make(4);
    meta = make(4);
    live = make(4);
    held = make(2);
    pointGeometry?.dispose();
    chipGeometry?.dispose();
    pointGeometry = quadGeometry(new InstancedBufferGeometry());
    chipGeometry = chipShape(new InstancedBufferGeometry());
    for (const g of [pointGeometry, chipGeometry]) {
      g.setAttribute("aPos", pos);
      g.setAttribute("aFrom", from);
      g.setAttribute("aMeta", meta);
      g.setAttribute("aLive", live);
      g.setAttribute("aHold", held);
      g.instanceCount = 0;
    }
    pointMesh.geometry.dispose();
    chipMesh.geometry.dispose();
    pointMesh.geometry = pointGeometry;
    chipMesh.geometry = chipGeometry;
  }

  let touched = false;

  return {
    meshes: [chipMesh, pointMesh],
    morph,
    hold,
    twinkle,
    setLayout(next, previous) {
      if (next.count > capacity) allocate(Math.ceil((next.count * 1.25) / 1024) * 1024);
      // Keep what a node was doing across the change, whatever its new index.
      const was = previous
        ? { live: (live.array as Float32Array).slice(), held: (held.array as Float32Array).slice() }
        : null;
      const mixNow = hold.value;
      for (let n = 0; n < next.count; n++) {
        const s = next.sites[next.site[n]!]!;
        const x = next.position[n * 3]!;
        const y = next.position[n * 3 + 1]!;
        const z = next.position[n * 3 + 2]!;
        pos.setXYZW(n, x, y, z, next.turn[n]!);
        meta.setXYZW(n, next.tier[n]!, next.peers[n]!, next.peers[n]! > 1 ? s.radius : COLUMN_PITCH / 2, s.height);
        const old = previous?.index.get(next.ids[n]!);
        if (previous && old !== undefined && was) {
          from.setXYZW(
            n,
            previous.position[old * 3]!,
            previous.position[old * 3 + 1]!,
            previous.position[old * 3 + 2]!,
            1,
          );
          live.setXYZW(n, was.live[old * 4]!, was.live[old * 4 + 1]!, was.live[old * 4 + 2]!, was.live[old * 4 + 3]!);
          const h = was.held[old * 2]! + (was.held[old * 2 + 1]! - was.held[old * 2]!) * mixNow;
          held.setXY(n, h, was.held[old * 2 + 1]!);
        } else {
          const l = 1.0005 / Math.hypot(x, y, z);
          from.setXYZW(n, x * l, y * l, z * l, 0);
          live.setXYZW(n, -100, 0, 1, noise(n));
          held.setXY(n, 0, 0);
        }
      }
      count = next.count;
      for (const a of [pos, from, meta, live, held]) a.needsUpdate = true;
      pointGeometry!.instanceCount = count;
      chipGeometry!.instanceCount = count;
      pointMesh.visible = count > 0;
    },
    spark(node, at, strength, linger) {
      if (node < 0 || node >= count) return;
      live.setXYZ(node, at, strength, linger);
      touched = true;
    },
    flush() {
      if (touched) live.needsUpdate = true;
      touched = false;
    },
    setHeld(set) {
      const mixNow = hold.value;
      for (let n = 0; n < count; n++) {
        const a = held.getX(n);
        held.setXY(n, a + (held.getY(n) - a) * mixNow, set?.has(n) ? 1 : 0);
      }
      held.needsUpdate = true;
    },
    setCloseness(pixels) {
      const t = Math.min(1, Math.max(0, (pixels - 1.7) / 2.6));
      near.value = t * t * (3 - 2 * t);
      chipMesh.visible = near.value > 0 && count > 0;
    },
    shiftTime(by) {
      for (let n = 0; n < count; n++) live.setX(n, Math.max(-100, live.getX(n) + by));
      live.needsUpdate = true;
    },
    dispose() {
      pointGeometry?.dispose();
      chipGeometry?.dispose();
      points.dispose();
      chips.dispose();
    },
  };
}

/** A hexagonal prism without a floor: side normals on +x, sides at distance 1, height 1. */
function chipShape(geometry: InstancedBufferGeometry): InstancedBufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const face: number[] = [];
  const index: number[] = [];
  const out = 2 / Math.sqrt(3);
  const corner = (k: number): [number, number] => {
    const a = ((k + 0.5) * Math.PI) / 3;
    return [Math.cos(a) * out, Math.sin(a) * out];
  };
  for (let k = 0; k < 6; k++) {
    const [ax, ay] = corner(k - 1);
    const [bx, by] = corner(k);
    const at = position.length / 3;
    position.push(ax, ay, -0.5, bx, by, -0.5, ax, ay, 0.5, bx, by, 0.5);
    const a = (k * Math.PI) / 3;
    for (const [u, v] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      normal.push(Math.cos(a), Math.sin(a), 0);
      face.push(u, v, 0, 0);
    }
    index.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
  }
  const centre = position.length / 3;
  position.push(0, 0, 0.5);
  normal.push(0, 0, 1);
  face.push(0, 0, 0, 1);
  for (let k = 0; k < 6; k++) {
    const [x, y] = corner(k);
    position.push(x, y, 0.5);
    normal.push(0, 0, 1);
    face.push(x, y, 0, 1);
    index.push(centre, centre + 1 + k, centre + 1 + ((k + 1) % 6));
  }
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute("aNormal", new BufferAttribute(new Float32Array(normal), 3));
  geometry.setAttribute("aFace", new BufferAttribute(new Float32Array(face), 4));
  geometry.setIndex(index);
  return geometry;
}

const noise = (n: number) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};
