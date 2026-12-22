/** White is attention: a ring around the node under the pointer, a hexagonal reticle on the chosen one. */
import { atan, exp, Fn, float, length, positionGeometry, uniform, varyingProperty, vec2, vec3, vec4 } from "three/tsl";
import { BufferGeometry, Mesh, Vector3 } from "three/webgpu";
import type { Palette } from "../palette";
import { type F, type Frame, hexagon, lightMaterial, offsetPixels, ramp, throughGlass, toClip } from "../shading";
import { quadGeometry } from "./quad";

export interface Reticle {
  mesh: Mesh;
  at: Vector3;
  /** radius in device pixels */
  radius: { value: number };
  opacity: { value: number };
  /** radians */
  turn: { value: number };
  dispose(): void;
}

export function createReticle(frame: Frame, palette: Palette, kind: "hover" | "selected"): Reticle {
  const at = uniform(new Vector3(0, 0, 1));
  const radius = uniform(10);
  const opacity = uniform(0);
  const turn = uniform(0);
  const pale = uniform(palette.blue200);
  const vQ = varyingProperty("vec3", `vReticle${kind}`);

  const material = lightMaterial();
  material.name = `${kind} reticle`;
  material.vertexNode = Fn(() => {
    const reach = radius.mul(2.6).toVar();
    vQ.assign(vec3(positionGeometry.xy.mul(2.6), throughGlass(at, frame)));
    return offsetPixels(toClip(at), positionGeometry.xy.mul(reach), frame);
  })();
  material.fragmentNode = Fn(() => {
    const q = vec2(
      vQ.x.mul(turn.cos()).sub(vQ.y.mul(turn.sin())),
      vQ.x.mul(turn.sin()).add(vQ.y.mul(turn.cos())),
    ).toVar();
    const pixel = float(1).div(radius);
    const width = frame.dpr.mul(kind === "selected" ? 0.85 : 0.6);
    const line = (d: F) => ramp(width.add(0.55), width.sub(0.45), d.sub(1).abs().div(pixel));
    const glow = exp(length(q).sub(1).abs().mul(-5))
      .mul(0.11)
      .mul(ramp(2.5, 1.6, length(q)));
    if (kind === "hover")
      return vec4(
        vec3(line(length(q)).mul(0.9).add(glow))
          .mul(opacity)
          .mul(vQ.z),
        0,
      );
    // Six corner brackets: the hexagon with its sides cut out.
    const slice = atan(q.y, q.x)
      .div(Math.PI / 3)
      .add(0.5)
      .fract()
      .sub(0.5)
      .abs();
    const corners = ramp(0.29, 0.34, slice);
    const light = pale.mul(glow).add(vec3(line(hexagon(q)).mul(corners.mul(0.9).add(0.1))));
    return vec4(light.mul(opacity).mul(vQ.z), 0);
  })();

  const mesh = new Mesh(quadGeometry(new BufferGeometry()), material);
  mesh.name = material.name;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 70;
  mesh.visible = false;
  return {
    mesh,
    at: at.value,
    radius,
    opacity,
    turn,
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
