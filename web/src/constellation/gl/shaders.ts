/**
 * The map's shaders (WebGL2). Stars and flows live in two small float textures that are refreshed
 * every frame; everything else (filaments, sparks, moons, arrowheads) looks its star or flow up there,
 * so thousands of moving parts cost almost nothing on the CPU.
 *
 * All drawing happens in device pixels and is antialiased analytically, so no multisampling is needed.
 * Colour is premultiplied: light is added (alpha 0), solid bodies cover what is behind them (alpha 1).
 */

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

/** Hexagon distance field, flat top and bottom, `r` from the centre to a corner. */
const HEXAGON = `
float hexagon(vec2 p, float r) {
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  float s = r * 0.866025404;
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * s, k.z * s), s);
  return length(p) * sign(p.y);
}
`;

/** Shared by every vertex shader: the lookups, the projection and the shape of a flow. */
const WORLD = `
uniform sampler2D uStars;
uniform sampler2D uFlows;
uniform vec2 uView;    // canvas size, device pixels
uniform vec3 uCamera;  // map point in the middle, device pixels per map unit
uniform float uBody;   // device pixels per unit of star radius
uniform float uDpr;
uniform float uTime;

vec4 star(int i, int part) { return texelFetch(uStars, ivec2(part, i), 0); }
vec4 flow(int i, int part) { return texelFetch(uFlows, ivec2(part, i), 0); }
vec2 project(vec2 at) { return (at - uCamera.xy) * uCamera.z + 0.5 * uView; }
vec4 clip(vec2 px) { return vec4(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0, 0.0, 1.0); }
const vec4 NOWHERE = vec4(2.0, 2.0, 2.0, 1.0);

// A flow is a quadratic curve that bows to one side, from rim to rim.
struct Curve { vec2 a; vec2 c; vec2 b; float span; };
Curve curve(vec4 f) {
  vec4 from = star(int(f.x), 0);
  vec4 to = star(int(f.y), 0);
  vec2 a = project(from.xy);
  vec2 b = project(to.xy);
  vec2 d = b - a;
  float span = max(length(d), 1e-3);
  vec2 side = vec2(d.y, -d.x) / span;
  vec2 c = (a + b) * 0.5 + side * span * f.z;
  float ra = from.z * uBody + 2.0 * uDpr;
  float rb = to.z * uBody + 3.5 * uDpr;
  a += normalize(c - a) * min(ra, span * 0.45);
  b += normalize(c - b) * min(rb, span * 0.45);
  return Curve(a, c, b, span);
}
vec2 along(Curve q, float t) { return mix(mix(q.a, q.c, t), mix(q.c, q.b, t), t); }
vec2 heading(Curve q, float t) { return normalize(mix(q.c - q.a, q.b - q.c, t) + 1e-5); }
`;

/** The sky: a faint nebula, a hexagon lattice that lights up as waves pass, and a slow falloff. */
export const SKY = {
  vertex: `${HEAD}
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`,
  fragment: `${HEAD}
uniform sampler2D uNoise;
uniform vec2 uView;
uniform vec3 uCamera;
uniform float uDpr;
uniform float uTime;
uniform vec4 uWaves[4];   // map x, y, radius of the front (map units), strength
uniform vec3 uVoid;
uniform vec3 uDeep;
uniform vec3 uGlow;
uniform vec3 uLine;
uniform vec2 uHeart;      // the centre star, device pixels
uniform float uLattice;
out vec4 color;

// Nearest cell of a flat-topped hexagon tiling, one unit from side to side: offset, then cell id.
vec4 cell(vec2 p) {
  const vec2 s = vec2(1.7320508, 1.0);
  vec4 c = floor(vec4(p, p - vec2(0.8660254, 0.5)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
  return dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 0.5);
}
float edge(vec2 p) { p = abs(p); return 0.5 - max(p.y, dot(p, vec2(0.8660254, 0.5))); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec2 px = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y);
  vec2 fromMiddle = (px - 0.5 * uView) / uDpr;
  vec2 at = fromMiddle * uDpr / uCamera.z + uCamera.xy;

  // Clouds sit far behind the stars, so they slide slower than the map.
  vec2 far = fromMiddle * 0.00072 + uCamera.xy * uCamera.z / uDpr * 0.00011;
  float cloud = texture(uNoise, far).r;
  float cloud2 = texture(uNoise, far * 2.3 + vec2(0.37, 0.11) + uCamera.xy * 0.00004).r;
  float mist = smoothstep(0.42, 0.95, cloud * 0.72 + cloud2 * 0.42);

  float reach = length((px - uHeart) / uView.y);
  vec3 c = uVoid;
  c += uDeep * (0.20 * exp(-reach * reach * 5.0) + 0.17 * mist);
  c += uGlow * mist * mist * mist * 0.035;

  // The lattice keeps its on-screen size within a factor of two at any zoom.
  float level = log2(uCamera.z / uDpr);
  float size = 84.0 * exp2(fract(level * 0.5) * 2.0 - 1.0) ;
  float blend = smoothstep(0.0, 1.0, fract(level * 0.5));
  float zoom = uCamera.z / uDpr;
  float unit = size / zoom;
  vec4 h = cell(at / unit);
  float e = edge(h.xy) * size * uDpr;
  float line = smoothstep(1.15, 0.2, e);

  float wave = 0.0;
  float spark = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 w = uWaves[i];
    if (w.w <= 0.0) continue;
    float d = distance(at, w.xy) - w.z;
    float front = d > 0.0 ? exp(-d * d / 420.0) : exp(-d * d / 9000.0);
    wave += front * w.w;
    vec2 centre = (at / unit - h.xy) * unit;
    float dc = distance(centre, w.xy) - w.z;
    float lit = step(0.72, hash(h.zw + float(i) * 7.0));
    spark += lit * (dc > 0.0 ? exp(-dc * dc / 700.0) : exp(-dc * dc / 5200.0)) * w.w;
  }
  float fade = sin(3.14159 * blend) * 0.55 + 0.45;
  // Seen only in patches, where the mist catches it, and around the centre.
  float quiet = uLattice * (0.05 + 0.85 * mist * mist + 0.30 * exp(-reach * reach * 8.0)) * fade;
  c += uLine * line * (quiet + wave * 0.34);
  c += uGlow * spark * 0.13 * smoothstep(0.0, 6.0, e);

  // Edges fall away, which keeps the eye on the map and panels readable.
  vec2 v = (px / uView - 0.5) * vec2(1.0, 1.05);
  c *= 1.0 - 0.45 * smoothstep(0.36, 0.9, length(v));
  // Dither: the gradients are too dark for 8 bits.
  c += (hash(px + fract(uTime)) - 0.5) / 255.0;
  color = vec4(c, 1.0);
}`,
};

/** Dust in three depths. The field wraps around, so it has no edge. */
export const DUST = {
  vertex: `${HEAD}
layout(location = 0) in vec4 aSeed;
uniform vec2 uView;
uniform vec3 uCamera;
uniform float uDpr;
uniform float uTime;
uniform float uStill;
out float vLight;
void main() {
  float depth = aSeed.z;
  float swell = pow(uCamera.z / uDpr, 0.07 + 0.10 * depth);
  vec2 field = uView * 1.7;
  vec2 slide = -uCamera.xy * uCamera.z * (0.05 + 0.20 * depth * depth);
  slide += vec2(uTime * uDpr * (0.6 + depth), 0.0) * (1.0 - uStill);
  vec2 p = mod(aSeed.xy * field + slide, field) - 0.5 * field;
  gl_Position = vec4((p * swell) / uView * vec2(2.0, -2.0), 0.0, 1.0);
  float size = mix(1.2, 2.7, depth * fract(aSeed.w * 7.3));
  gl_PointSize = size * uDpr + 1.0;
  float twinkle = mix(1.0, 0.72 + 0.28 * sin(uTime * (0.4 + aSeed.w) + aSeed.w * 40.0), 1.0 - uStill);
  vLight = mix(0.16, 0.80, pow(depth * fract(aSeed.w * 3.7 + 0.2), 1.4)) * twinkle;
}`,
  fragment: `${HEAD}
uniform vec3 uTint;
in float vLight;
out vec4 color;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  color = vec4(uTint * vLight * smoothstep(1.0, 0.15, d), 0.0);
}`,
};

export const FILAMENT_STEPS = 36;

/** A flow: a filament that starts broad at the sender and ends in a point at the receiver. */
export const FILAMENT = {
  vertex: `${HEAD}${WORLD}
const float STEPS = ${FILAMENT_STEPS}.0;
out float vAcross;
out float vHalf;
out float vT;
out float vLong;
flat out vec4 vTint;
flat out vec2 vMood;
void main() {
  vec4 f = flow(gl_InstanceID, 0);
  vec4 g = flow(gl_InstanceID, 2);
  vTint = flow(gl_InstanceID, 1);
  if (vTint.a < 0.003 || g.x < 0.004) { gl_Position = NOWHERE; return; }
  Curve q = curve(f);
  float side = gl_VertexID % 2 == 0 ? -1.0 : 1.0;
  float t = float(gl_VertexID / 2) / STEPS * g.x;
  vec2 dir = heading(q, t);
  float width = f.w * pow(uCamera.z / uDpr, 0.45) * uDpr * (1.0 + g.y * 0.35);
  float ideal = mix(width, width * 0.22, smoothstep(0.0, 1.0, t)) * 0.5;
  vHalf = max(ideal, 0.42 * uDpr);
  // Too thin to draw at its true width: draw it fainter instead.
  vTint.a *= mix(1.0, clamp(ideal / vHalf, 0.55, 1.0), 0.8);
  float room = vHalf + (4.0 + 5.0 * g.y) * uDpr;
  vAcross = side * room;
  vT = t;
  vLong = length(q.b - q.a);
  vMood = vec2(g.y, g.x);
  gl_Position = clip(along(q, t) + vec2(-dir.y, dir.x) * side * room);
}`,
  fragment: `${HEAD}
uniform float uDpr;
in float vAcross;
in float vHalf;
in float vT;
in float vLong;
flat in vec4 vTint;
flat in vec2 vMood;
out vec4 color;
void main() {
  float d = abs(vAcross);
  float core = smoothstep(vHalf + 0.7 * uDpr, max(0.0, vHalf - 0.7 * uDpr), d);
  float haze = (3.2 + 3.0 * vMood.x) * uDpr;
  float halo = exp(-max(0.0, d - vHalf) * max(0.0, d - vHalf) / (haze * haze * 0.42)) * smoothstep(vHalf + haze * 1.35, vHalf, d);
  float body = mix(0.80, 0.52, vT);
  // The end that is still being drawn glows.
  float tip = vMood.y < 0.995 ? exp(-(vMood.y - vT) * vLong / (26.0 * uDpr)) : 0.0;
  float light = core * (body + 0.35 * vMood.x) + halo * (0.15 + 0.14 * vMood.x) + (core + halo * 0.6) * tip;
  vec3 c = mix(vTint.rgb, vec3(1.0), clamp(core * vMood.x * 0.22 + tip * core * 0.6, 0.0, 1.0));
  float a = light * vTint.a;
  color = vec4(c * a, a * 0.42);
}`,
};

/** Money on its way: short streaks with a bright head, pointing where they go. */
export const SPARK = {
  vertex: `${HEAD}${WORLD}
layout(location = 0) in vec4 aSpark;   // flow, progress (or phase), size, light
layout(location = 1) in vec2 aPace;    // speed factor, stretch
uniform float uAmbient;                // 1: progress follows the flow's own clock
uniform float uSince;                  // seconds since the table was written
out vec2 vP;
flat out vec4 vTint;
flat out float vStretch;
void main() {
  int i = int(aSpark.x);
  vec4 g = flow(i, 2);
  vec4 tint = flow(i, 1);
  // The table says where the stream was when it was written, and how fast it goes on.
  float t = uAmbient > 0.5 ? fract(aSpark.y + (g.z + uSince * g.w) * aPace.x) : aSpark.y;
  float light = aSpark.w * (1.0 + 0.5 * g.y);
  if (uAmbient > 0.5) light *= uAmbient * tint.a * smoothstep(0.0, 0.07, t) * smoothstep(1.0, 0.93, t) * step(t, g.x);
  if (light < 0.004) { gl_Position = NOWHERE; return; }
  Curve q = curve(flow(i, 0));
  vec2 corner = vec2(gl_VertexID % 2 == 0 ? -1.0 : 1.0, gl_VertexID < 2 ? -1.0 : 1.0);
  float zoom = pow(uCamera.z / uDpr, 0.4);
  float size = aSpark.z * uDpr * zoom * 3.4;
  vec2 dir = heading(q, t);
  vStretch = aPace.y;
  // The head sits a third of the way back from the front of the streak.
  vec2 local = vec2(corner.x * size * aPace.y - size * (aPace.y - 1.0), corner.y * size);
  vP = vec2(local.x, local.y) / size;
  vTint = vec4(mix(tint.rgb, vec3(1.0), 0.45), light);
  gl_Position = clip(along(q, t) + dir * local.x + vec2(-dir.y, dir.x) * local.y);
}`,
  fragment: `${HEAD}
in vec2 vP;
flat in vec4 vTint;
flat in float vStretch;
out vec4 color;
void main() {
  float tail = vP.x < 0.0 ? vP.x / max(1.0, vStretch * 2.0 - 1.0) : vP.x;
  float width = vP.x < 0.0 ? mix(1.0, 0.35, clamp(-tail, 0.0, 1.0)) : 1.0;
  float d = length(vec2(tail, vP.y / width));
  float glow = exp(-d * d * 7.0) * 0.55;
  float head = exp(-dot(vP, vP) * 26.0);
  float edge = smoothstep(1.0, 0.6, max(abs(tail), abs(vP.y)));
  vec3 c = mix(vTint.rgb, vec3(1.0), head * 0.75);
  color = vec4(c * (glow + head) * edge * vTint.a, 0.0);
}`,
};

/** Arrowheads, for directions that must read without motion. */
export const ARROW = {
  vertex: `${HEAD}${WORLD}
uniform vec2 uArrow;   // where along the flow, how strongly they show on every flow
out vec2 vP;
flat out vec4 vTint;
flat out float vSize;
void main() {
  vec4 g = flow(gl_InstanceID, 2);
  vec4 tint = flow(gl_InstanceID, 1);
  float atEnd = step(0.99, uArrow.x);
  float show = max(g.y * atEnd, uArrow.y) * step(0.98, g.x) * tint.a;
  if (show < 0.02) { gl_Position = NOWHERE; return; }
  vec4 f = flow(gl_InstanceID, 0);
  Curve q = curve(f);
  float size = (5.2 + min(f.w, 5.0) * 0.9 + g.y * 1.4) * uDpr * pow(uCamera.z / uDpr, 0.3);
  if (q.span < size * 5.0) { gl_Position = NOWHERE; return; }
  float t = atEnd > 0.5 ? 1.0 - size * 0.55 / q.span : uArrow.x;
  vec2 corner = vec2(gl_VertexID % 2 == 0 ? -1.0 : 1.0, gl_VertexID < 2 ? -1.0 : 1.0) * (size + 2.0 * uDpr);
  vec2 dir = heading(q, t);
  vP = corner;
  vSize = size;
  vTint = vec4(mix(tint.rgb, vec3(1.0), 0.35), show);
  gl_Position = clip(along(q, t) + dir * corner.x + vec2(-dir.y, dir.x) * corner.y);
}`,
  fragment: `${HEAD}
uniform float uDpr;
in vec2 vP;
flat in vec4 vTint;
flat in float vSize;
out vec4 color;
void main() {
  // A chevron: a wedge with a smaller wedge cut out of its back.
  vec2 p = vec2(vP.x, abs(vP.y)) / vSize;
  float outer = dot(p - vec2(0.62, 0.0), normalize(vec2(0.62, 1.0)));
  float notch = dot(p - vec2(-0.12, 0.0), normalize(vec2(0.62, 1.0)));
  float back = -p.x - 0.62;
  float d = max(max(outer, -notch), back) * vSize;
  float a = smoothstep(0.7 * uDpr, -0.7 * uDpr, d) * vTint.a;
  color = vec4(vTint.rgb * a, a * 0.8);
}`,
};

/** FluxNodes in orbit: tiny hexagons in the colour of their tier. Drawn in two halves, behind and in front. */
export const MOON = {
  vertex: `${HEAD}${WORLD}${HEXAGON}
layout(location = 0) in vec4 aOrbit;   // star, orbit radius beyond the body (map units), angle, speed
layout(location = 1) in vec4 aTint;    // colour, size
layout(location = 2) in vec2 aPlane;   // squash, tilt
uniform float uHalf;
uniform float uStill;
out vec2 vP;
flat out vec4 vTint;
flat out float vR;
void main() {
  int i = int(aOrbit.x);
  vec4 s = star(i, 0);
  float angle = aOrbit.z + uTime * aOrbit.w * (1.0 - uStill);
  float depth = sin(angle);
  if (s.w < 0.05 || depth * uHalf < 0.0) { gl_Position = NOWHERE; return; }
  float radius = (s.z + aOrbit.y) * uBody;
  vec2 o = vec2(cos(angle), depth * aPlane.x) * radius;
  float c = cos(aPlane.y), n = sin(aPlane.y);
  vec2 at = project(s.xy) + vec2(o.x * c - o.y * n, o.x * n + o.y * c) * s.w;
  vR = max(aTint.w * uBody, 1.5 * uDpr) * (1.0 + 0.16 * depth);
  float room = vR * 3.2;
  vec2 corner = vec2(gl_VertexID % 2 == 0 ? -1.0 : 1.0, gl_VertexID < 2 ? -1.0 : 1.0) * room;
  vP = corner;
  float dim = star(i, 2).w;
  vTint = vec4(aTint.rgb, s.w * (0.78 + 0.22 * depth) * (1.0 - dim * 0.62));
  gl_Position = clip(at + corner);
}`,
  fragment: `${HEAD}${HEXAGON}
uniform float uDpr;
in vec2 vP;
flat in vec4 vTint;
flat in float vR;
out vec4 color;
void main() {
  float d = hexagon(vP, vR);
  float body = smoothstep(0.6 * uDpr, -0.6 * uDpr, d);
  float glow = exp(-max(d, 0.0) / (vR * 0.55)) * 0.34 * smoothstep(vR * 2.2, vR * 0.6, d);
  float a = body * vTint.a;
  color = vec4(vTint.rgb * (body + glow) * vTint.a, a);
}`,
};

/** Thin outlines around stars: orbits, the selection, ripples. */
export const RING = {
  vertex: `${HEAD}${WORLD}
layout(location = 0) in vec4 aRing;    // star, radius beyond the body (map units), extra pixels, line width
layout(location = 1) in vec4 aTint;
layout(location = 2) in vec4 aPlane;   // squash, tilt, shape (0 ellipse, 1 hexagon, 2 corners, 3 dial, 4 dots), turn
out vec2 vP;
flat out vec4 vTint;
flat out vec4 vShape;                  // radius, half line width, squash, shape
flat out float vTurn;
void main() {
  int i = int(aRing.x);
  vec4 s = star(i, 0);
  float show = aTint.a * s.w;
  if (show < 0.004) { gl_Position = NOWHERE; return; }
  float radius = (s.z + aRing.y) * uBody + aRing.z * uDpr;
  float room = radius * 1.16 + 3.0 * uDpr;
  vec2 corner = vec2(gl_VertexID % 2 == 0 ? -1.0 : 1.0, gl_VertexID < 2 ? -1.0 : 1.0) * room;
  float c = cos(aPlane.y), n = sin(aPlane.y);
  vP = vec2(corner.x * c + corner.y * n, -corner.x * n + corner.y * c);
  vTint = vec4(aTint.rgb, show);
  vShape = vec4(radius, max(aRing.w * uDpr * 0.5, 0.35 * uDpr), aPlane.x, aPlane.z);
  vTurn = aPlane.w;
  gl_Position = clip(project(s.xy) + corner);
}`,
  fragment: `${HEAD}${HEXAGON}
uniform float uDpr;
in vec2 vP;
flat in vec4 vTint;
flat in vec4 vShape;
flat in float vTurn;
out vec4 color;
void main() {
  float d;
  float mask = 1.0;
  if (vShape.w > 3.5) {
    // A swarm: dots all around, for an address that deals with a crowd.
    const float SECTOR = 6.2831853 / 14.0;
    float a = atan(vP.y, vP.x) + vTurn * 6.2831853;
    a = (fract(a / SECTOR) - 0.5) * SECTOR;
    d = distance(length(vP) * vec2(cos(a), sin(a)), vec2(vShape.x, 0.0));
  } else if (vShape.w > 2.5) {
    // A graduated circle: a tick every five degrees, a long one every thirty.
    float l = length(vP);
    float turns = atan(vP.y, vP.x) / 6.2831853 + vTurn;
    float near5 = abs(fract(turns * 72.0 + 0.5) - 0.5) / 72.0 * 6.2831853 * l;
    float near30 = abs(fract(turns * 12.0 + 0.5) - 0.5) / 12.0 * 6.2831853 * l;
    float inward = vShape.x - l;
    float tick5 = max(near5, max(-inward, inward - 3.5 * uDpr));
    float tick30 = max(near30, max(-inward, inward - 7.0 * uDpr));
    d = min(abs(inward), min(tick5, tick30));
    d = max(d, 0.0);
  } else if (vShape.w < 0.5) {
    vec2 q = vec2(vP.x, vP.y / vShape.z);
    float l = length(q);
    // Distance to the ellipse, first order.
    vec2 grad = vec2(q.x, q.y / vShape.z) / max(l, 1e-3);
    d = abs(l - vShape.x) / max(length(grad), 1e-3);
  } else {
    d = abs(hexagon(vP, vShape.x));
    if (vShape.w > 1.5) {
      float corner = abs(fract(atan(vP.y, vP.x) / 1.04719755 + 0.5 + vTurn) - 0.5);
      mask = smoothstep(0.17, 0.13, corner);
    }
  }
  float a = smoothstep(vShape.y + 0.6 * uDpr, max(0.0, vShape.y - 0.6 * uDpr), d) * mask * vTint.a;
  color = vec4(vTint.rgb * a, a * 0.55);
}`,
};

export const ORBIT_STEPS = 96;

/**
 * Orbits around the centre, one for each hop: a hairline with ticks like the limb of a sextant. Each half is a
 * thin strip along its line, so only the pixels near it cost anything.
 */
export const ORBIT = {
  vertex: `${HEAD}${WORLD}
layout(location = 0) in vec4 aOrbit;   // middle (map x, y), radius (map units), degrees between ticks
layout(location = 1) in vec4 aShape;   // how much longer it is along x and y, half (-1, 1), light
// half the angle it covers, half the length of the gap at its start (pixels), money runs down, middle of the angle
layout(location = 2) in vec4 aSpan;
const float STEPS = ${ORBIT_STEPS}.0;
const float ROOM = 9.0;
out float vAcross;
out float vAngle;
out float vOff;                        // the angle from the middle of the arc
flat out vec4 vRule;                   // degrees between ticks, light, half angle, half gap (pixels)
out float vScale;                      // pixels per radian here
out float vEnd;                        // pixels to the end where the name is
void main() {
  float off = mix(-aSpan.x, aSpan.x, float(gl_VertexID / 2) / STEPS);
  float angle = aSpan.w + off;
  float s = sin(angle), c = cos(angle) * aShape.z;
  float ds = cos(angle), dc = -sin(angle) * aShape.z;
  bool down = aSpan.z > 0.5;
  vec2 at = (down ? vec2(s, c) : vec2(c, s)) * aShape.xy * aOrbit.z * uCamera.z;
  vec2 along = (down ? vec2(ds, dc) : vec2(dc, ds)) * aShape.xy * aOrbit.z * uCamera.z;
  vScale = length(along);
  vec2 out_ = vec2(along.y, -along.x) / max(vScale, 1e-3);
  out_ *= sign(dot(out_, at) + 1e-4);
  float side = gl_VertexID % 2 == 0 ? -1.5 : ROOM;
  vAcross = side * uDpr;
  vAngle = degrees(angle);
  vOff = degrees(off);
  vRule = vec4(aOrbit.w, aShape.w, degrees(aSpan.x), aSpan.y * uDpr);
  // The arc is flat where it begins, so its length there is as good as straight.
  vEnd = (angle + 1.5707963) * aOrbit.z * uCamera.z * (down ? aShape.y : aShape.x);
  gl_Position = clip(project(aOrbit.xy) + at + out_ * vAcross);
}`,
  fragment: `${HEAD}
uniform float uDpr;
uniform vec3 uTint;
in float vAcross;
in float vAngle;
in float vOff;
in float vScale;
in float vEnd;
flat in vec4 vRule;
out vec4 color;
float rule(float every, float reach) {
  float off = abs(fract(vAngle / every + 0.5) - 0.5) * every * 0.0174532925 * vScale;
  return smoothstep(0.9 * uDpr, 0.2 * uDpr, off) * step(0.0, vAcross) * step(vAcross, reach * uDpr);
}
void main() {
  float line = smoothstep(1.0 * uDpr, 0.25 * uDpr, abs(vAcross));
  float marks = max(rule(vRule.x, 3.5) * 0.8, rule(vRule.x * 6.0, 7.5) * 1.5);
  float a = max(line, marks) * vRule.y;
  a *= smoothstep(vRule.w, vRule.w + 14.0 * uDpr, vEnd);
  // An arc that stops somewhere fades out.
  a *= vRule.z > 89.0 ? 1.0 : smoothstep(vRule.z, vRule.z - 7.0, abs(vOff));
  if (a < 0.002) discard;
  color = vec4(uTint * a, a * 0.25);
}`,
};

/**
 * A star: a hexagonal core with a rim, a glow, and six fine rays, the pattern a telescope with a
 * hexagonal mirror gives a bright star.
 */
export const STAR = {
  vertex: `${HEAD}${WORLD}
out vec2 vP;
flat out float vR;
flat out vec4 vTint;
flat out vec4 vState;
flat out vec4 vLook;
flat out float vPresence;
flat out float vRoom;
void main() {
  vec4 s = star(gl_InstanceID, 0);
  if (s.w < 0.004) { gl_Position = NOWHERE; return; }
  vTint = star(gl_InstanceID, 1);
  vState = star(gl_InstanceID, 2);
  vLook = star(gl_InstanceID, 3);
  vPresence = s.w;
  vR = max(s.z * uBody, 1.7 * uDpr) * (0.35 + 0.65 * s.w) * (1.0 + 0.10 * vState.y + 0.18 * vState.z);
  float rays = max(vLook.y, vState.z * 0.8);
  vRoom = vR * (2.7 + 5.2 * rays) + 9.0 * uDpr;
  vec2 corner = vec2(gl_VertexID % 2 == 0 ? -1.0 : 1.0, gl_VertexID < 2 ? -1.0 : 1.0) * vRoom;
  vP = corner;
  gl_Position = clip(project(s.xy) + corner);
}`,
  fragment: `${HEAD}${HEXAGON}
uniform float uDpr;
uniform float uTime;
uniform vec3 uInk;
uniform vec3 uCorona;
in vec2 vP;
flat in float vR;
flat in vec4 vTint;     // colour, brightness
flat in vec4 vState;    // shape, emphasis, flash, dim
flat in vec4 vLook;     // filled, rays, charging, phase
flat in float vPresence;
flat in float vRoom;
out vec4 color;

vec2 turn(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(p.x * c - p.y * s, p.x * s + p.y * c); }

void main() {
  float shape = vState.x;
  float hush = 1.0 - vState.w * 0.62;
  float light = vTint.a * hush;
  float far = length(vP);
  float ease = smoothstep(vRoom, vRoom * 0.35, far);
  float aa = 0.7 * uDpr;
  float soft = vR * 0.14;
  float d = hexagon(vP, vR - soft) - soft;
  float inside = smoothstep(aa, -aa, d);
  vec3 tint = vTint.rgb;
  vec3 add = vec3(0.0);
  vec3 body = vec3(0.0);
  float cover = inside;

  if (shape > 2.5) {
    // The shielded pool: frosted, its inside not to be made out.
    float bands = 0.5 + 0.5 * sin((vP.x + vP.y) / uDpr * 0.9);
    body = mix(uInk, tint * 0.42, 0.35 + 0.35 * bands) ;
    body += tint * smoothstep(1.6 * uDpr, 0.0, abs(d + 0.8 * uDpr)) * 0.75;
    add = tint * exp(-max(d, 0.0) / (vR * 0.7)) * 0.20;
  } else if (shape > 1.5) {
    // Block rewards: an open gate that new coins come out of.
    float outer = abs(d + 1.1 * uDpr);
    float inner = abs(hexagon(turn(vP, uTime * 0.25), vR * 0.66));
    float eye = exp(-far * far / (vR * vR * 0.085));
    body = uInk + tint * (smoothstep(1.7 * uDpr, 0.2 * uDpr, outer) + 0.6 * smoothstep(1.3 * uDpr, 0.2 * uDpr, inner));
    body += mix(tint, vec3(1.0), 0.7) * eye * 1.1;
    add = tint * exp(-max(d, 0.0) / (vR * 0.55)) * 0.34;
  } else if (shape > 0.5) {
    // A fold: seven small cells, for the many addresses inside.
    float r = vR * 0.40;
    float cells = hexagon(vP, r);
    for (int i = 0; i < 6; i++) {
      float a = 1.04719755 * float(i) + 0.52359878;
      cells = min(cells, hexagon(vP - vec2(cos(a), sin(a)) * r * 1.92, r));
    }
    cover = smoothstep(aa, -aa, cells);
    body = mix(uInk, tint, 0.30 + 0.22 * vState.y) * cover;
    body += tint * smoothstep(1.3 * uDpr, 0.2 * uDpr, abs(cells + 0.7 * uDpr)) * (0.65 + 0.35 * vState.y);
    add = tint * exp(-max(cells, 0.0) / (vR * 0.35)) * 0.13;
  } else {
    float filled = max(vLook.x, vState.z);
    // 0 in the middle, 1 on the rim, measured in hexagons so the light keeps the shape.
    float h = clamp(1.0 + hexagon(vP, vR) / (vR * 0.866), 0.0, 1.4);
    float x = mix(h, far / vR, 0.45);
    // An unopened star is a small fire seen through glass. An opened one burns out to its rim.
    vec3 glass = uInk * 0.55 + tint * (0.10 + 0.62 * exp(-x * x * 5.0)) + vec3(1.0) * 0.95 * exp(-x * x * 24.0);
    vec3 fire = mix(tint, vec3(1.0), 0.10 + 0.90 * exp(-x * x * x * 1.9));
    fire = mix(fire, mix(uCorona, tint, 0.55), 0.55 * smoothstep(0.62, 1.05, h));
    float rim = smoothstep(1.3 * uDpr, 0.2 * uDpr, abs(d + 0.7 * uDpr));
    body = mix(glass, fire, filled) + tint * rim * mix(0.62, 0.34, filled);
    float spread = vR * mix(0.44, 0.72, filled);
    float corona = max(0.0, vLook.y - 0.5) * 2.0;
    add = tint * (exp(-max(d, 0.0) / spread) * mix(0.26, 0.44, filled) + exp(-max(d, 0.0) / (spread * 0.3)) * 0.22);
    add += uCorona * corona * (exp(-max(d, 0.0) / (vR * 1.7)) * 0.42);
    add += tint * vState.z * exp(-max(d, 0.0) / (vR * 1.5)) * 0.7;
  }

  // Six rays, one through the middle of each side.
  float rays = max(vLook.y, vState.z * 0.8);
  if (rays > 0.01) {
    float s = 0.0;
    float reach = vR * (2.2 + 5.0 * rays);
    for (int i = 0; i < 3; i++) {
      float a = 0.52359878 + 1.04719755 * float(i);
      vec2 dir = vec2(cos(a), sin(a));
      float l = abs(dot(vP, dir));
      float w = abs(dot(vP, vec2(-dir.y, dir.x)));
      float along = max(0.0, 1.0 - l / reach);
      float width = max(0.55 * uDpr, vR * 0.05) * (0.45 + along);
      s += exp(-w * w / (width * width)) * along * along * along;
    }
    add += mix(tint, vec3(1.0), 0.55) * s * rays * 1.15;
  }

  float level = mix(light, 1.0, max(vState.y * 0.75, vState.z)) * mix(hush, 1.0, vState.y);
  vec3 c = body * cover * mix(0.35, 1.0, level) * mix(1.0, 0.62, vState.w) + add * ease * level * (1.0 - cover);
  c = mix(c, c * mix(uCorona, tint, 0.35) * 1.15, vState.w * 0.85);
  color = vec4(c * vPresence, cover * vPresence);
}`,
};
