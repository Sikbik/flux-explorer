import { BufferAttribute, type BufferGeometry } from "three/webgpu";

/** Gives a geometry the corners of a square from -1 to 1. Most layers draw instances of it. */
export function quadGeometry<T extends BufferGeometry>(geometry: T): T {
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  return geometry;
}
