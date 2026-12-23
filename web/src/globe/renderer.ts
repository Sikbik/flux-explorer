/**
 * three.js's renderer with only what the globe needs. The stock `WebGPURenderer` is this same class plus
 * a library that maps every built-in material, light and tone mapper. The globe uses none of those, and
 * leaving them out saves about 50 KB.
 */
import { Renderer, WebGLBackend, WebGPUBackend } from "three/webgpu";

/** Drivers that have the processor do the drawing, by the names they go by. */
const NO_CARD = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export interface MadeRenderer {
  renderer: Renderer;
  /** Once it has started: whether the processor does the drawing, for want of a graphics card. */
  onProcessor(): boolean;
}

export function createRenderer(canvas: HTMLCanvasElement, forceWebGL: boolean): MadeRenderer {
  const settings = {
    canvas,
    alpha: true,
    antialias: false,
    depth: false,
    powerPreference: "high-performance" as const,
    // WebGPU can be present and still fail to give an adapter; then the renderer switches by itself.
    getFallback: () => webgl(),
  };
  let noCard = false;
  const webgl = () => {
    // The context that three.js would ask for. Without a graphics card some browsers refuse one that has to be
    // fast, and others only tell by the name of the driver.
    const wanted: WebGLContextAttributes = { alpha: true, antialias: false, depth: false, stencil: false };
    const fast = canvas.getContext("webgl2", { ...wanted, failIfMajorPerformanceCaveat: true });
    const context = fast ?? canvas.getContext("webgl2", wanted);
    const names = context?.getExtension("WEBGL_debug_renderer_info");
    const driver = context?.getParameter(names?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER);
    noCard = !fast || NO_CARD.test(String(driver));
    return new WebGLBackend({ ...settings, context: context ?? undefined });
  };
  const renderer = new Renderer(forceWebGL || !("gpu" in navigator) ? webgl() : new WebGPUBackend(settings), settings);
  // Marks the renderer for the few places in three.js that ask which family it belongs to.
  Object.assign(renderer, { isWebGPURenderer: true });
  return {
    renderer,
    onProcessor: () => {
      const { device } = renderer.backend as { device?: { adapterInfo?: { isFallbackAdapter?: boolean } } };
      return noCard || device?.adapterInfo?.isFallbackAdapter === true;
    },
  };
}
