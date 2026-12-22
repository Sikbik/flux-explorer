/**
 * Land: one small hexagon per cell of the lattice, lying on the surface. Shores are brightest and the
 * interior recedes, so a continent reads as a lit outline and leaves room for the nodes on it. When a
 * shockwave passes, the cells ride up on it.
 *
 * The lattice nests, so detail follows the size of the planet on screen: as cells grow apart the next
 * finer level fades in between them.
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
  max,
  mix,
  normalize,
  positionGeometry,
  sin,
  uniform,
  varyingProperty,
  vec3,
  vec4,
} from "three/tsl";
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Vector3 } from "three/webgpu";
import type { Land } from "../land";
import type { Palette } from "../palette";
import { angleBetween, type Frame, hexagon, lightMaterial, MAX_WAVES, ramp, throughGlass, toClip } from "../shading";
import { quadGeometry } from "./quad";

export interface HoneycombLayer {
  mesh: Mesh;
  /** picks the levels for a pitch: `pixels` is the size of one radian on screen, in CSS pixels */
  setScale(pixels: number, coarse: boolean): void;
  dispose(): void;
}

/** Closest the cells may sit, in CSS pixels, before a level is dropped. */
const MIN_PITCH = 3.9;

export function createHoneycomb(frame: Frame, palette: Palette, land: Land): HoneycombLayer {
  const geometry = quadGeometry(new InstancedBufferGeometry());
  geometry.setAttribute("aCell", new InstancedBufferAttribute(land.cells, 4));
  geometry.setAttribute("aInfo", new InstancedBufferAttribute(land.info, 4, true));
  geometry.instanceCount = land.counts[2];

  /** how far each level has faded in, and the hexagon radius that goes with it (world units) */
  const levels = uniform(new Vector3(1, 1, 1));
  const radius = uniform(0.0025);
  const c = {
    blue600: uniform(palette.blue600),
    shore: uniform(palette.blue400),
    hot: uniform(palette.blue200),
  };

  const vPlace = varyingProperty("vec3", "vLandPlace");
  const vColor = varyingProperty("vec3", "vLandColor");

  const material = lightMaterial();
  material.name = "land";
  material.vertexNode = Fn(() => {
    const cell = attribute("aCell", "vec4");
    const info = attribute("aInfo", "vec4");
    const n = cell.xyz.toVar();
    const level = mix(mix(levels.x, levels.y, ramp(0.1, 0.4, info.y)), levels.z, ramp(0.6, 0.9, info.y));

    // Ride the shockwaves.
    const lift = float(0).toVar();
    const heat = float(0).toVar();
    for (let i = 0; i < MAX_WAVES; i++) {
      const front = frame.waveFront.element(i);
      const shape = frame.waveShape.element(i);
      const from = angleBetween(n, front.xyz).toVar();
      const behind = front.w.sub(from).toVar();
      const crest = exp(behind.div(shape.y).pow2().negate()).toVar();
      const wake = ramp(0, 0.04, behind)
        .mul(exp(behind.max(0).mul(-5.5)))
        .mul(behind.mul(95).cos());
      lift.addAssign(crest.add(wake.mul(0.35)).mul(shape.w));
      heat.addAssign(crest.mul(0.78).add(wake.max(0).mul(0.3)).mul(shape.x));
      heat.addAssign(exp(from.mul(from).mul(-240)).mul(shape.z).mul(0.5));
    }

    // The opening: cells rise into place behind an expanding front.
    const arrival = frame.reveal.mul(3.6).sub(angleBetween(n, frame.revealFrom)).sub(info.z.mul(0.12)).toVar();
    const shown = ramp(0, 0.3, arrival).toVar();
    heat.addAssign(
      ramp(0, 0.12, arrival)
        .mul(ramp(0.55, 0.12, arrival))
        .mul(0.8),
    );
    lift.addAssign(shown.oneMinus().mul(-0.03));

    const p = n.mul(lift.add(1.0008)).toVar();
    const toEye = normalize(cameraPosition.sub(p)).toVar();
    const facing = dot(n, toEye).toVar();
    const clip = toClip(p).toVar();
    const pixels = radius.mul(frame.scale).div(max(clip.w, 0.01)).toVar();

    // Tangent frame, turned so the flat sides face the neighbouring cells.
    const east = normalize(vec3(n.z, 0, n.x.negate())).toVar();
    const north = cross(n, east).toVar();
    const right = east.mul(cell.w.cos()).add(north.mul(cell.w.sin())).toVar();
    const up = cross(n, right).toVar();

    // Near the limb a hexagon gets thinner than a pixel. Widen it to one and dim it to match, so the
    // land never shimmers.
    const thin = max(facing.abs(), 0.05).mul(pixels);
    const widen = max(float(0.72).div(thin), 1).toVar();
    const spill = float(1)
      .add(float(1.2).div(max(pixels, 0.6)))
      .toVar();
    const q = positionGeometry.xy.mul(spill.mul(1.16)).toVar();
    const flat = right.mul(q.x).add(up.mul(q.y)).toVar();
    const slope = normalize(toEye.sub(n.mul(facing)).add(vec3(1e-5, 0, 0))).toVar();
    flat.addAssign(slope.mul(dot(flat, slope)).mul(widen.sub(1)));
    // Halftone: a cell's size carries its tone. Full at the shore, small inland and away from the light.
    const shoreness = exp(info.x.mul(-3.6)).toVar();
    const lit = dot(n, frame.key).mul(0.5).add(0.5).toVar();
    const swell = sin(n.x.mul(6.1).add(n.y.mul(3.7)).add(1.3)).mul(sin(n.z.mul(5.3).sub(n.y.mul(6.9)).add(4.1)));
    const tone = mix(0.34, 0.92, shoreness)
      .mul(lit.mul(0.74).add(0.42))
      .mul(info.w.mul(0.34).add(0.83))
      .mul(swell.mul(0.2).add(1))
      .clamp(0.05, 1)
      .toVar();
    const dot_ = tone.max(heat.mul(1.1)).min(1).sqrt().mul(0.62).add(0.38).toVar();
    const corner = p.add(flat.mul(radius).mul(level.mul(shown)).mul(dot_)).toVar();

    const base = mix(c.blue600.mul(0.8), c.shore.mul(0.88), shoreness.mul(shoreness).mul(0.7));
    const near = ramp(-0.04, 0.12, facing).toVar();
    const light = tone.mul(0.55).add(0.45).mul(facing.abs().mul(0.5).add(0.5));
    const color = base
      .mul(light)
      .mul(mix(throughGlass(p, frame).mul(1.5), 1, near))
      .toVar();
    color.addAssign(
      mix(c.blue600.mul(1.4), c.hot, heat.clamp(0, 1).pow(1.6))
        .mul(heat)
        .mul(mix(throughGlass(p, frame).mul(0.8), 1.05, near)),
    );
    color.mulAssign(frame.hush.mul(-0.45).add(1));
    vColor.assign(color.mul(level).div(widen));
    vPlace.assign(vec3(q, pixels.mul(level).mul(dot_)));

    return toClip(corner);
  })();

  material.fragmentNode = Fn(() => {
    const d = hexagon(vPlace.xy).toVar();
    const aa = max(fwidth(d), 0.001);
    const shape = ramp(float(1).add(aa.mul(0.55)), float(1).sub(aa.mul(0.65)), d);
    // Small cells are solid. Large ones open up into tiles: a bright rim around a darker face.
    const open = ramp(4, 11, vPlace.z);
    const face = mix(0.34, 1, ramp(0.62, 0.95, d));
    return vec4(vColor.mul(shape).mul(mix(1, face, open)), 0);
  })();

  const mesh = new Mesh(geometry, material);
  mesh.name = "land";
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 20;

  return {
    mesh,
    setScale(pixels, coarse) {
      // A level is in full when its cells are MIN_PITCH apart, and starts to appear a little before.
      const fade = (level: 1 | 2) => {
        const pitch = land.pitch[level] * pixels;
        const t = Math.min(1, Math.max(0, (pitch - MIN_PITCH * 0.86) / (MIN_PITCH * 0.4)));
        return t * t * (3 - 2 * t);
      };
      const mid = fade(1);
      const fine = coarse ? 0 : fade(2) * mid;
      levels.value.set(1, mid, fine);
      const pitch0 = land.pitch[0];
      const pitch1 = land.pitch[1];
      const pitch2 = land.pitch[2];
      const pitch = (pitch0 + (pitch1 - pitch0) * mid) * (1 - fine) + pitch2 * fine;
      radius.value = pitch * 0.4;
      geometry.instanceCount = land.counts[fine > 0 ? 2 : mid > 0 ? 1 : 0];
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
