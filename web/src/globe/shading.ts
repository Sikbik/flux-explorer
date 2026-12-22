/**
 * What every layer's shader shares: the per-frame uniforms and a few TSL helpers.
 *
 * Two rules keep WebGPU and WebGL2 identical and cheap. Nothing uses a depth buffer to hide things
 * behind the planet: `exposure` works it out per vertex, with a soft limb, so the far side can stay
 * faintly visible through the glass. And all animation is a function of time in the vertex shader,
 * so no compute passes and no per-frame buffer writes.
 */
import {
  atan,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  dot,
  Fn,
  float,
  length,
  max,
  mix,
  normalize,
  renderGroup,
  sqrt,
  texture,
  uniform,
  uniformArray,
  vec2,
  vec4,
} from "three/tsl";
import {
  AddEquation,
  CustomBlending,
  DataTexture,
  DoubleSide,
  LinearFilter,
  type Node,
  NodeMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RedFormat,
  RepeatWrapping,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  ZeroFactor,
} from "three/webgpu";
import type { Land } from "./land";

export type F = Node<"float">;
export type V2 = Node<"vec2">;
export type V3 = Node<"vec3">;
export type V4 = Node<"vec4">;

/** Shockwaves alive at the same time. A burst reuses the oldest. */
export const MAX_WAVES = 4;

export function createFrame(land: Land | null) {
  const shore = shoreTexture(land);
  const range = land?.shore.range ?? 6;
  return {
    /** degrees from the shore at a point of the unit sphere, positive inland */
    shoreDistance: (n: V3): F => {
      const u = atan(n.x, n.z)
        .div(2 * Math.PI)
        .add(0.5);
      const v = float(0.5).sub(n.y.clamp(-1, 1).asin().div(Math.PI));
      return texture(shore, vec2(u, v), 0).r.mul(255).sub(128).div(127).mul(range);
    },
    dispose: () => shore.dispose(),
    /** engine seconds, rebased now and then so floats stay precise */
    time: uniform(0).setGroup(renderGroup),
    /** device pixels covered by one world unit at distance 1 */
    scale: uniform(1000).setGroup(renderGroup),
    /** size of the drawing buffer */
    size: uniform(new Vector2(1, 1)).setGroup(renderGroup),
    /** device pixels per CSS pixel */
    dpr: uniform(1).setGroup(renderGroup),
    /** the unit marks are sized in: a CSS pixel on a large planet, less on a small one, so that a phone
     * shows the same picture and not a coarser one. In device pixels. */
    mark: uniform(1).setGroup(renderGroup),
    /** where the light comes from, world space; it follows the camera so the composition holds */
    key: uniform(new Vector3(0, 0, 1)).setGroup(renderGroup),
    /** 0..1 how far the opening reveal has spread from `revealFrom` */
    reveal: uniform(1).setGroup(renderGroup),
    revealFrom: uniform(new Vector3(0, 0, 1)).setGroup(renderGroup),
    /** how much of the far side shows through the glass */
    ghost: uniform(GHOST).setGroup(renderGroup),
    /** 0..1 how much a highlight holds everything else back */
    hush: uniform(0).setGroup(renderGroup),
    /** xyz origin, w angle of the front (radians) */
    waveFront: uniformArray<"vec4">(vectors(), "vec4").setGroup(renderGroup),
    /** x crest strength, y crest width (radians), z light at the origin, w lift (world units) */
    waveShape: uniformArray<"vec4">(vectors(), "vec4").setGroup(renderGroup),
  };
}

export type Frame = ReturnType<typeof createFrame>;

function shoreTexture(land: Land | null): DataTexture {
  const { data, width, height } = land?.shore ?? { data: new Uint8Array([0]), width: 1, height: 1 };
  const map = new DataTexture(data, width, height, RedFormat, UnsignedByteType);
  map.wrapS = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  return map;
}

const vectors = () => Array.from({ length: MAX_WAVES }, () => new Vector4());

/** How much of the far side shows through the planet, seen from afar. */
export const GHOST = 0.13;

export const toClip = (p: V3): V4 => cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(p, 1));

/**
 * Smoothstep that may also run downhill (`from` above `to`). GLSL leaves that case undefined for its
 * own smoothstep, so the shaders use this one and behave the same on both backends.
 */
export const ramp = /*@__PURE__*/ Fn(([from, to, x]: [F, F, F]) => {
  const t = x.sub(from).div(to.sub(from)).clamp(0, 1).toVar();
  return t.mul(t).mul(float(3).sub(t.mul(2)));
});

/** 1 in the open, falling to 0 where the planet stands between the camera and `p`. */
export const exposure = /*@__PURE__*/ Fn(([p]: [V3]) => {
  const toPoint = p.sub(cameraPosition).toVar();
  const distance = length(toPoint).toVar();
  const direction = toPoint.div(distance);
  const closest = dot(cameraPosition, direction).negate().toVar();
  const gap = sqrt(max(dot(cameraPosition, cameraPosition).sub(closest.mul(closest)), 0));
  const beyond = ramp(-0.01, 0.05, distance.sub(closest));
  return float(1).sub(beyond.mul(ramp(1.0, 0.982, gap)));
});

/**
 * The same, with the ghost of the far side mixed in. The planet is clear only where there is sea, so
 * whatever lies behind land stays hidden and the near side keeps its shape.
 */
export const throughGlass = (p: V3, frame: Frame): F => {
  const direction = normalize(p.sub(cameraPosition)).toVar();
  const closest = dot(cameraPosition, direction).negate().toVar();
  const gap = dot(cameraPosition, cameraPosition).sub(closest.mul(closest));
  const half = sqrt(max(float(1).sub(gap), 0));
  const window = normalize(cameraPosition.add(direction.mul(closest.sub(half))));
  const clear = ramp(0.35, -0.35, frame.shoreDistance(window));
  return mix(clear.mul(frame.ghost), 1, exposure(p));
};

/** Moves a clip-space point by device pixels. */
export const offsetPixels = (clip: V4, pixels: V2, frame: Frame): V4 =>
  vec4(clip.xy.add(pixels.mul(vec2(2, 2)).div(frame.size).mul(clip.w)), clip.z, clip.w);

/** Angle between two unit vectors, precise for small angles. */
export const angleBetween = (a: V3, b: V3): F => length(a.sub(b)).mul(0.5).min(1).asin().mul(2);

/** Distance field of a hexagon whose sides sit at distance 1 from the centre, side normals on +x. */
export const hexagon = (q: V2): F =>
  max(q.x.abs(), max(q.dot(vec2(0.5, 0.8660254)).abs(), q.dot(vec2(-0.5, 0.8660254)).abs()));

/** Cheap hash for shader-side variety. */
export const hash = (n: F): F => n.mul(12.9898).sin().mul(43758.5453).fract();

/** Material that adds light and never touches the alpha channel. */
export function lightMaterial(): NodeMaterial {
  const material = new NodeMaterial();
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  // Ribbons and beams turn towards the camera in clip space, so either side may end up in front.
  material.side = DoubleSide;
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  material.blendSrc = OneFactor;
  material.blendDst = OneFactor;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;
  return material;
}

/** Material that covers what is behind it by its alpha; the shader writes premultiplied colour. */
export function coverMaterial(): NodeMaterial {
  const material = lightMaterial();
  material.blendDst = OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = OneFactor;
  material.blendDstAlpha = OneMinusSrcAlphaFactor;
  return material;
}
