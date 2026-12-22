/**
 * The planet: a sphere of dark glass, drawn by tracing the view ray through it in one quad. That gives
 * an exact, smooth silhouette at any size, and both surfaces at once: the near one with its graticule
 * and shore contours, and the far one showing faintly through.
 */
import {
  atan,
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  dFdx,
  dFdy,
  dot,
  exp,
  Fn,
  float,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  select,
  sqrt,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { BufferAttribute, BufferGeometry, Mesh, Vector4 } from "three/webgpu";
import type { Palette } from "../palette";
import { angleBetween, coverMaterial, type F, type Frame, GHOST, MAX_WAVES, ramp, type V3 } from "../shading";

const DEGREES = 180 / Math.PI;

export interface PlanetLayer {
  mesh: Mesh;
  /** the part of the screen the planet and its atmosphere can reach, in clip space */
  bounds: Vector4;
  /** 0..1 extra light in the atmosphere, for the moment a block lands */
  pulse: { value: number };
  /** slow outward drift of the shore contours, 0..1 */
  tide: { value: number };
  /** strength of the light around the limb; close to the ground the horizon fills the view and needs less */
  glare: { value: number };
  dispose(): void;
}

export function createPlanet(frame: Frame, palette: Palette): PlanetLayer {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);

  const bounds = uniform(new Vector4(-1, -1, 1, 1));
  const pulse = uniform(0);
  const tide = uniform(0);
  const glare = uniform(1);
  const c = {
    deep: uniform(palette.void),
    blue900: uniform(palette.blue900),
    blue800: uniform(palette.blue800),
    blue700: uniform(palette.blue700),
    blue600: uniform(palette.blue600),
    blue500: uniform(palette.blue500),
    blue400: uniform(palette.blue400),
    blue200: uniform(palette.blue200),
  };

  const ray = varyingProperty("vec3", "vRay");

  /** Hairlines at every multiple of `step` degrees, `width` pixels wide, gone where they would crowd. */
  const graticule = (n: V3, dx: V3, dy: V3, step: number, width: F): F => {
    const flat = max(n.x.mul(n.x).add(n.z.mul(n.z)), 1e-5);
    const cos = sqrt(flat);
    const latitude = n.y.clamp(-1, 1).asin().mul(DEGREES);
    const longitude = atan(n.x, n.z).mul(DEGREES);
    const perPixelLat = length(vec2(dx.y, dy.y)).div(cos).mul(DEGREES);
    const perPixelLon = length(vec2(n.z.mul(dx.x).sub(n.x.mul(dx.z)), n.z.mul(dy.x).sub(n.x.mul(dy.z))))
      .div(flat)
      .mul(DEGREES);
    const line = (angle: F, perPixel: F) => {
      const pixels = angle.div(step).add(0.5).fract().sub(0.5).abs().mul(step).div(max(perPixel, 1e-6));
      const crowd = ramp(5, 22, float(step).div(max(perPixel, 1e-6)));
      return ramp(width.mul(0.5).add(0.6), width.mul(0.5).sub(0.4), pixels).mul(crowd);
    };
    return max(line(latitude, perPixelLat), line(longitude, perPixelLon));
  };

  const material = coverMaterial();
  material.name = "planet";
  material.vertexNode = Fn(() => {
    const corner = mix(bounds.xy, bounds.zw, positionGeometry.xy).toVar();
    const view = cameraProjectionMatrixInverse.mul(vec4(corner, 0.5, 1)).toVar();
    ray.assign(cameraWorldMatrix.mul(vec4(view.xyz.div(view.z.negate()), 0)).xyz);
    return vec4(corner, 0.5, 1);
  })();

  material.fragmentNode = Fn(() => {
    const direction = normalize(ray).toVar();
    const along = dot(cameraPosition, direction).negate().toVar();
    const cameraSq = dot(cameraPosition, cameraPosition).toVar();
    const gap = select(along.greaterThan(0), sqrt(max(cameraSq.sub(along.mul(along)), 0)), sqrt(cameraSq)).toVar();
    const pixel = max(along, 0.05).div(frame.scale).toVar();
    const cover = float(1).sub(gap).div(pixel).add(0.5).clamp(0, 1).toVar();
    // Half the chord through the sphere; also the cosine between the surface and the view.
    const half = sqrt(max(float(1).sub(gap.mul(gap)), 0)).toVar();
    const near = normalize(cameraPosition.add(direction.mul(along.sub(half)))).toVar();
    const far = normalize(cameraPosition.add(direction.mul(along.add(half)))).toVar();
    const limb = normalize(cameraPosition.add(direction.mul(along))).toVar();
    const dx = dFdx(near).toVar();
    const dy = dFdy(near).toVar();

    const reveal = ramp(0, 0.25, frame.reveal.mul(3.6).sub(angleBetween(near, frame.revealFrom))).toVar();
    const lit = dot(near, frame.key).mul(0.5).add(0.5).toVar();
    const limbLit = ramp(-0.75, 0.95, dot(limb, frame.key)).toVar();
    const facing = half;

    // Body: near-black glass, a little deeper blue towards the light, with depth from the chord.
    const body = mix(c.deep.mul(1.15), c.blue900.mul(0.52), lit.mul(lit)).toVar();
    body.addAssign(c.blue800.mul(float(1).sub(facing).clamp(0, 1).pow(2.4)).mul(limbLit.mul(0.2).add(0.035)));
    // Light that entered at the lit side gathers softly inside the opposite wall, as in a glass ball.
    const gathered = dot(far, frame.key).negate().max(0).pow(5);
    body.addAssign(c.blue700.mul(gathered).mul(facing).mul(0.05));

    // The far surface, seen through the glass.
    const farShore = frame.shoreDistance(far).toVar();
    const farLand = ramp(-0.25, 0.35, farShore);
    const farEdge = exp(farShore.mul(1.5).abs().negate());
    const haze = facing.mul(0.75).add(0.25).mul(frame.ghost.div(GHOST)).toVar();
    body.addAssign(
      c.blue700
        .mul(farLand.mul(0.02).add(farEdge.mul(0.035)))
        .mul(haze)
        .mul(reveal),
    );
    const farGrid = graticule(far, dFdx(far).toVar(), dFdy(far).toVar(), 30, frame.mark.mul(1.1).max(1));
    body.addAssign(c.blue600.mul(farGrid).mul(0.05).mul(haze).mul(reveal));

    // The near surface: land as faintly raised glass, the shore, and contour lines out at sea.
    const distance = frame.shoreDistance(near).toVar();
    const perPixel = max(length(vec2(dFdx(distance), dFdy(distance))), 1e-4).toVar();
    const inland = ramp(perPixel.negate(), perPixel, distance).toVar();
    const surface = ramp(0.02, 0.35, facing).mul(reveal).toVar();
    body.addAssign(c.blue800.mul(inland).mul(0.16).mul(surface).mul(lit.mul(0.8).add(0.3)));
    const shoreLine = ramp(1.5, 0.35, distance.abs().div(perPixel));
    body.addAssign(c.blue500.mul(shoreLine).mul(0.2).mul(surface));
    const sea = distance.negate().toVar();
    const spacing = 1.15;
    const contour = sea.div(spacing).sub(tide).fract().sub(0.5).abs().mul(spacing).div(perPixel);
    const contourFade = ramp(0.35, 1.0, sea)
      .mul(ramp(5.4, 1.2, sea))
      .mul(ramp(3, 9, float(spacing).div(perPixel)));
    body.addAssign(
      c.blue600
        .mul(ramp(1.15, 0.2, contour))
        .mul(contourFade)
        .mul(0.17)
        .mul(surface),
    );

    // Graticule: every 30 degrees, and every 10 fainter.
    const width = frame.mark.mul(0.75).max(0.8);
    const majors = graticule(near, dx, dy, 30, width);
    const minors = graticule(near, dx, dy, 10, width);
    const grid = max(majors.mul(0.2), minors.mul(0.085))
      .mul(surface)
      .mul(float(1).sub(inland.mul(0.55)));
    body.addAssign(c.blue500.mul(grid).mul(lit.mul(0.7).add(0.45)));

    // Shockwaves crossing the sea, and the light an event throws on the glass around it.
    for (let n = 0; n < MAX_WAVES; n++) {
      const front = frame.waveFront.element(n);
      const shape = frame.waveShape.element(n);
      const from = angleBetween(near, front.xyz).toVar();
      const behind = front.w.sub(from).toVar();
      // At sea the front is a hairline with a short glow behind it and a few fading ripples.
      const line = exp(behind.div(shape.y.mul(0.2)).pow2().negate());
      const trail = ramp(-0.004, 0.012, behind).mul(exp(behind.max(0).div(shape.y).mul(-0.9)));
      const ripples = ramp(0, 0.05, behind)
        .mul(exp(behind.max(0).mul(-6)))
        .mul(behind.mul(95).cos().mul(0.5).add(0.5).clamp(0, 1).pow(4));
      const view = facing.mul(0.7).add(0.3);
      body.addAssign(mix(c.blue500, c.blue200, 0.35).mul(line).mul(shape.x).mul(view).mul(0.62));
      body.addAssign(
        c.blue600
          .mul(trail.mul(0.3).add(ripples.mul(0.16)))
          .mul(shape.x)
          .mul(view),
      );
      const glow = exp(from.mul(from).mul(-150))
        .mul(0.55)
        .add(exp(from.mul(-8)).mul(0.2));
      body.addAssign(c.blue500.mul(glow).mul(shape.z));
      const farRing = exp(front.w.sub(angleBetween(far, front.xyz)).div(shape.y.mul(2)).pow2().negate());
      body.addAssign(c.blue600.mul(farRing).mul(shape.x).mul(0.09).mul(haze));
    }

    // The rim: a broad fresnel falloff and a hairline of light where the glass turns away.
    const edge = float(1).sub(facing).clamp(0, 1).toVar();
    const breath = pulse.mul(0.6).add(1).mul(glare).toVar();
    const crescent = limbLit.mul(limbLit).mul(limbLit).toVar();
    body.addAssign(c.blue600.mul(edge.pow(5)).mul(crescent.mul(0.5).add(0.06)).mul(breath));
    body.addAssign(c.blue400.mul(edge.pow(13)).mul(crescent.mul(1.35).add(0.05)).mul(breath));

    // Atmosphere: light that hugs the limb and falls off with height, strongest towards the key light.
    const height = max(gap.sub(1), 0).toVar();
    const tight = exp(height.div(-0.0105)).mul(crescent.mul(1.5).add(0.055));
    const middle = exp(height.div(-0.036)).mul(crescent.mul(0.5).add(0.035));
    const wide = exp(height.div(-0.13)).mul(limbLit.mul(limbLit).mul(0.13).add(0.012));
    const air = vec3(0).toVar();
    air.addAssign(mix(c.blue400, c.blue200, crescent).mul(tight));
    air.addAssign(c.blue600.mul(middle));
    air.addAssign(c.blue700.mul(wide));
    air.mulAssign(breath);
    air.mulAssign(ramp(1.6, 1.2, gap));
    air.mulAssign(ramp(0, 0.4, frame.reveal));

    const alpha = cover.mul(0.96);
    return vec4(mix(air, body, cover), alpha);
  })();

  const mesh = new Mesh(geometry, material);
  mesh.name = "planet";
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 10;

  return {
    mesh,
    bounds: bounds.value,
    pulse,
    tide,
    glare,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
