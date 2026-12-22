/**
 * The light a data centre throws on the ground around it. It says "many nodes here" when a tower is
 * seen from straight above, and grounds the tower when it is not.
 */
import {
  attribute,
  cross,
  exp,
  Fn,
  fwidth,
  length,
  max,
  normalize,
  positionGeometry,
  uniform,
  varyingProperty,
  vec3,
  vec4,
} from "three/tsl";
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh } from "three/webgpu";
import { bearing } from "../land";
import type { Palette } from "../palette";
import { type Frame, hexagon, lightMaterial, ramp, throughGlass, toClip } from "../shading";
import type { Layout } from "../sites";
import { quadGeometry } from "./quad";

/** Share of plain blue in the glow. */
const LEAN = 0.72;

export interface PadLayer {
  mesh: Mesh;
  setLayout(layout: Layout): void;
  /** 0..1 how far the pads have faded in */
  shown: { value: number };
  dispose(): void;
}

export function createPads(frame: Frame, palette: Palette): PadLayer {
  const shown = uniform(0);
  const vQ = varyingProperty("vec3", "vPadQ");
  const vColor = varyingProperty("vec3", "vPadColor");
  const material = lightMaterial();
  material.name = "site glow";
  material.vertexNode = Fn(() => {
    const at = attribute("aPad", "vec4");
    const glow = attribute("aGlow", "vec4");
    const n = at.xyz.toVar();
    const east = normalize(vec3(n.z, 0, n.x.negate())).toVar();
    const north = cross(n, east).toVar();
    const right = east.mul(at.w.cos()).add(north.mul(at.w.sin())).toVar();
    const up = cross(n, right);
    const p = normalize(n.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(glow.w)))
      .mul(1.0012)
      .toVar();
    vQ.assign(vec3(positionGeometry.xy, glow.w));
    vColor.assign(glow.xyz.mul(shown).mul(throughGlass(p, frame)).mul(frame.hush.mul(-0.86).add(1)));
    return toClip(p);
  })();
  material.fragmentNode = Fn(() => {
    const r = length(vQ.xy);
    const pool = exp(r.mul(r).mul(-5.2)).sub(0.0055).max(0);
    const d = hexagon(vQ.xy).toVar();
    const pixel = max(fwidth(d), 1e-4);
    const outline = ramp(frame.dpr.add(0.4), frame.dpr.mul(0.2), d.sub(0.52).abs().div(pixel));
    return vec4(vColor.mul(pool.add(outline.mul(0.42))), 0);
  })();

  const shape = (pads: Float32Array, glow: Float32Array) => {
    const geometry = quadGeometry(new InstancedBufferGeometry());
    geometry.setAttribute("aPad", new InstancedBufferAttribute(pads, 4));
    geometry.setAttribute("aGlow", new InstancedBufferAttribute(glow, 4));
    geometry.instanceCount = pads.length / 4;
    return geometry;
  };
  const mesh = new Mesh(shape(new Float32Array(4), new Float32Array(4)), material);
  mesh.name = "site glow";
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 30;
  mesh.visible = false;

  return {
    mesh,
    shown,
    setLayout(layout) {
      const sites = layout.sites.filter((s) => s.nodes.length >= 5);
      const pads = new Float32Array(sites.length * 4);
      const glow = new Float32Array(sites.length * 4);
      const tiers = [palette.cumulus, palette.nimbus, palette.stratus];
      sites.forEach((s, n) => {
        const count = s.nodes.length;
        pads.set([...s.position, bearing(s.position, s.tangent)], n * 4);
        const strength = Math.min(0.2, 0.03 + 0.017 * Math.log2(count));
        // Mostly the planet's own blue, with a lean towards the tiers. An even mix of the three would be grey.
        const mixed = [palette.blue600.r * LEAN, palette.blue600.g * LEAN, palette.blue600.b * LEAN];
        s.tiers.forEach((share, t) => {
          mixed[0]! += ((tiers[t]!.r * share) / count) * (1 - LEAN);
          mixed[1]! += ((tiers[t]!.g * share) / count) * (1 - LEAN);
          mixed[2]! += ((tiers[t]!.b * share) / count) * (1 - LEAN);
        });
        glow.set(
          [
            mixed[0]! * strength,
            mixed[1]! * strength,
            mixed[2]! * strength,
            s.radius * 1.4 + 0.008 + 0.0021 * Math.sqrt(count),
          ],
          n * 4,
        );
      });
      mesh.geometry.dispose();
      mesh.geometry = shape(pads, glow);
      mesh.visible = sites.length > 0;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
