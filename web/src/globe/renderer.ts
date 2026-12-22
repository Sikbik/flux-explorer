/**
 * three.js's renderer with only what the globe needs. The stock `WebGPURenderer` is this same class plus
 * a library that maps every built-in material, light and tone mapper. The globe uses none of those, and
 * leaving them out saves about 50 KB.
 */
import { Renderer, WebGLBackend, WebGPUBackend } from "three/webgpu";

export function createRenderer(canvas: HTMLCanvasElement, forceWebGL: boolean): Renderer {
  const settings = {
    canvas,
    alpha: true,
    antialias: false,
    depth: false,
    powerPreference: "high-performance" as const,
    // WebGPU can be present and still fail to give an adapter; then the renderer switches by itself.
    getFallback: () => new WebGLBackend(settings),
  };
  const webgl = forceWebGL || !("gpu" in navigator);
  const renderer = new Renderer(webgl ? new WebGLBackend(settings) : new WebGPUBackend(settings), settings);
  // Marks the renderer for the few places in three.js that ask which family it belongs to.
  Object.assign(renderer, { isWebGPURenderer: true });
  return renderer;
}
