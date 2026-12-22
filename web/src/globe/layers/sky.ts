/** A few quiet stars behind the planet, for depth: they shift against it as the camera travels. */
import {
  attribute,
  cameraProjectionMatrix,
  cameraViewMatrix,
  exp,
  Fn,
  length,
  positionGeometry,
  uniform,
  varyingProperty,
  vec3,
  vec4,
} from "three/tsl";
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh } from "three/webgpu";
import type { Palette } from "../palette";
import { type Frame, lightMaterial, offsetPixels, ramp } from "../shading";
import { quadGeometry } from "./quad";

const STARS = 760;

export interface SkyLayer {
  mesh: Mesh;
  dispose(): void;
}

export function createSky(frame: Frame, palette: Palette): SkyLayer {
  const geometry = quadGeometry(new InstancedBufferGeometry());
  const stars = new Float32Array(STARS * 4);
  let seed = 20260118;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let n = 0; n < STARS; n++) {
    const z = random() * 2 - 1;
    const a = random() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    // Many faint, few bright.
    stars.set([r * Math.cos(a), z, r * Math.sin(a), random() ** 5], n * 4);
  }
  geometry.setAttribute("aStar", new InstancedBufferAttribute(stars, 4));
  geometry.instanceCount = STARS;

  const pale = uniform(palette.blue200);
  const vQ = varyingProperty("vec3", "vStar");
  const material = lightMaterial();
  material.name = "stars";
  material.vertexNode = Fn(() => {
    const star = attribute("aStar", "vec4");
    const clip = cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(star.xyz, 0)).xyz, 1)).toVar();
    const size = star.w.mul(0.75).add(0.62).mul(frame.dpr).mul(2.2);
    vQ.assign(vec3(positionGeometry.xy, star.w.mul(0.62).add(0.09)));
    const placed = offsetPixels(clip, positionGeometry.xy.mul(size), frame).toVar();
    return vec4(placed.xy, placed.w.mul(0.5), placed.w);
  })();
  material.fragmentNode = Fn(() => {
    const r = length(vQ.xy);
    const light = exp(r.mul(r).mul(-4.5))
      .sub(0.011)
      .max(0)
      .mul(vQ.z)
      .mul(ramp(0, 0.6, frame.reveal));
    return vec4(pale.mul(light), 0);
  })();

  const mesh = new Mesh(geometry, material);
  mesh.name = "stars";
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 0;
  return {
    mesh,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
