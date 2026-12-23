/** Drivers that have the processor do the drawing, by the names they go by. */
const NO_CARD = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export interface OpenedWebGL {
  gl: WebGL2RenderingContext | null;
  /** The processor does the drawing, for want of a graphics card, and the page waits for every frame. */
  onProcessor: boolean;
}

/**
 * Opens WebGL 2 on a canvas. Without a graphics card some browsers refuse a context that has to be fast, and others
 * only tell by the name of the driver.
 */
export function openWebGL(canvas: HTMLCanvasElement, wanted: WebGLContextAttributes): OpenedWebGL {
  const fast = canvas.getContext("webgl2", { ...wanted, failIfMajorPerformanceCaveat: true });
  const gl = fast ?? canvas.getContext("webgl2", wanted);
  const names = gl?.getExtension("WEBGL_debug_renderer_info");
  const driver = gl?.getParameter(names?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  return { gl, onProcessor: !fast || NO_CARD.test(String(driver)) };
}
