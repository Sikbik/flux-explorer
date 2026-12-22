/** Pointer, wheel and pinch: drag to move, wheel or pinch to zoom, click to select, double click to open. */
import type { Camera } from "./camera";
import type { Point } from "./layout";

export interface InputTarget {
  camera: Camera;
  hoverAt(at: Point | null): void;
  selectAt(at: Point, touch: boolean): void;
  /** the second click of a double click */
  openSelected(): void;
  wake(): void;
}

/** Pixels a press may wander and still count as a click. */
const SLOP = 5;
const DOUBLE_MS = 320;

/** Without `movable`, stars can be hovered and clicked but the page keeps wheel, drag and pinch for itself. */
export function attachInput(canvas: HTMLCanvasElement, stage: InputTarget, movable = true): () => void {
  const { camera } = stage;
  const pointers = new Map<number, Point>();
  let pressed: Point | null = null;
  let dragging = false;
  let pinch: { distance: number; middle: Point } | null = null;
  let speed: Point = { x: 0, y: 0 };
  let movedAt = 0;
  let clickedAt = 0;
  let clickedPlace: Point = { x: -99, y: -99 };
  let hovering: Point | null = null;
  let hoverFrame = 0;

  const idle = movable ? "grab" : "default";
  canvas.style.touchAction = movable ? "none" : "auto";
  canvas.style.cursor = idle;

  const place = (event: MouseEvent): Point => {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return null;
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  const down = (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, place(event));
    speed = { x: 0, y: 0 };
    if (pointers.size === 1) {
      pressed = place(event);
      dragging = false;
    } else {
      // A second finger turns a press into a pinch.
      pressed = null;
      dragging = false;
      if (movable) pinch = spread();
    }
  };

  const move = (event: PointerEvent) => {
    const at = place(event);
    const before = pointers.get(event.pointerId);
    if (!before) {
      // Looking up what is under the pointer once per frame is enough.
      hovering = at;
      hoverFrame ||= requestAnimationFrame(() => {
        hoverFrame = 0;
        if (hovering && pointers.size === 0) stage.hoverAt(hovering);
      });
      return;
    }
    pointers.set(event.pointerId, at);
    if (pinch) {
      const now = spread();
      if (!now) return;
      camera.pan(now.middle.x - pinch.middle.x, now.middle.y - pinch.middle.y);
      camera.zoomAt(now.middle, now.distance / Math.max(1, pinch.distance), true);
      pinch = now;
      stage.wake();
      return;
    }
    if (!dragging && pressed && Math.hypot(at.x - pressed.x, at.y - pressed.y) > SLOP) {
      if (!movable) {
        pressed = null;
        return;
      }
      dragging = true;
      canvas.style.cursor = "grabbing";
      stage.hoverAt(null);
      canvas.style.cursor = "grabbing";
    }
    if (!dragging) return;
    const dx = at.x - before.x;
    const dy = at.y - before.y;
    camera.pan(dx, dy);
    const dt = Math.max(1, event.timeStamp - movedAt) / 1000;
    movedAt = event.timeStamp;
    speed = { x: speed.x * 0.6 + (dx / dt) * 0.4, y: speed.y * 0.6 + (dy / dt) * 0.4 };
    stage.wake();
  };

  const up = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    const at = place(event);
    if (pinch) {
      pinch = pointers.size >= 2 ? spread() : null;
      return;
    }
    if (dragging) {
      if (event.timeStamp - movedAt < 60) camera.release(speed.x, speed.y);
      canvas.style.cursor = idle;
      stage.wake();
    } else if (pressed && event.type === "pointerup") {
      const touch = event.pointerType === "touch";
      const again =
        event.timeStamp - clickedAt < DOUBLE_MS && Math.hypot(at.x - clickedPlace.x, at.y - clickedPlace.y) < 24;
      if (again) {
        clickedAt = 0;
        stage.openSelected();
      } else {
        clickedAt = event.timeStamp;
        clickedPlace = at;
        stage.selectAt(at, touch);
      }
    }
    dragging = false;
    pressed = null;
  };

  const leave = () => {
    hovering = null;
    if (pointers.size === 0) stage.hoverAt(null);
  };

  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    // Lines and pages to pixels, and pinch gestures on a trackpad arrive as small ctrl+wheel steps.
    const pixels = event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 320 : 1);
    const step = Math.max(-120, Math.min(120, pixels));
    camera.zoomAt(place(event), Math.exp(-step * (event.ctrlKey ? 0.011 : 0.0024)));
    stage.wake();
  };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("pointerleave", leave);
  if (movable) canvas.addEventListener("wheel", wheel, { passive: false });
  return () => {
    cancelAnimationFrame(hoverFrame);
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointercancel", up);
    canvas.removeEventListener("pointerleave", leave);
    canvas.removeEventListener("wheel", wheel);
  };
}
