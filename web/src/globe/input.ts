/**
 * Pointer, wheel, pinch and keys. The globe sits in a scrolling page, so a plain wheel and a vertical
 * swipe always scroll the page; only a pinch, or the wheel with ctrl or meta held, zooms.
 */
export interface InputTarget {
  hold(): void;
  drag(dx: number, dy: number, dt: number): void;
  release(stalled: number): void;
  zoomBy(factor: number): void;
  rotateBy(dLat: number, dLon: number): void;
  hover(x: number, y: number): void;
  leave(): void;
  click(x: number, y: number): void;
  reset(): void;
}

const CLICK_SLOP = 5;

/** Listens on the canvas and returns a function that stops. */
export function listen(canvas: HTMLCanvasElement, target: InputTarget): () => void {
  const abort = new AbortController();
  const { signal } = abort;
  const pointers = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number } | null = null;
  let dragging = false;
  let pinch = 0;
  let last = 0;

  const styles = { touchAction: canvas.style.touchAction, cursor: canvas.style.cursor };
  canvas.style.touchAction = "pan-y";
  canvas.style.cursor = "grab";

  const local = (e: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };

  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size === 1) {
        start = p;
        dragging = false;
        last = e.timeStamp;
      } else if (pointers.size === 2) {
        pinch = spread();
        start = null;
        target.leave();
      }
    },
    { signal },
  );

  canvas.addEventListener(
    "pointermove",
    (e) => {
      const p = local(e);
      const before = pointers.get(e.pointerId);
      if (!before) {
        if (e.pointerType !== "touch") target.hover(p.x, p.y);
        return;
      }
      pointers.set(e.pointerId, p);
      if (pointers.size === 2) {
        const now = spread();
        if (pinch > 0 && now > 0) target.zoomBy(now / pinch);
        pinch = now;
        return;
      }
      if (!dragging && start && Math.hypot(p.x - start.x, p.y - start.y) > CLICK_SLOP) {
        dragging = true;
        canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = "grabbing";
        target.leave();
        target.hold();
      }
      if (dragging) {
        target.drag(p.x - before.x, p.y - before.y, (e.timeStamp - last) / 1000);
        last = e.timeStamp;
      }
    },
    { signal },
  );

  const end = (e: PointerEvent, clicked: boolean) => {
    if (!pointers.delete(e.pointerId)) return;
    if (dragging && pointers.size === 0) {
      dragging = false;
      canvas.style.cursor = "grab";
      target.release((e.timeStamp - last) / 1000);
    } else if (clicked && start && pointers.size === 0) {
      const p = local(e);
      target.click(p.x, p.y);
    }
    if (pointers.size === 0) start = null;
    // One finger left after a pinch starts over, so the view does not jump.
    pinch = 0;
  };
  canvas.addEventListener("pointerup", (e) => end(e, true), { signal });
  canvas.addEventListener("pointercancel", (e) => end(e, false), { signal });
  canvas.addEventListener("pointerleave", (e) => !pointers.has(e.pointerId) && target.leave(), { signal });

  canvas.addEventListener(
    "wheel",
    (e) => {
      // A trackpad pinch arrives as a wheel with ctrl held.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      target.zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY * lines)) * 0.0085));
    },
    { signal, passive: false },
  );

  // Safari reports a trackpad pinch with its own events.
  let scale = 1;
  const gesture = (run: (scale: number) => void) => (e: Event) => {
    e.preventDefault();
    run((e as Event & { scale?: number }).scale ?? 1);
  };
  canvas.addEventListener(
    "gesturestart",
    gesture(() => (scale = 1)),
    { signal },
  );
  canvas.addEventListener(
    "gesturechange",
    gesture((now) => {
      if (pointers.size < 2) target.zoomBy(now / scale);
      scale = now;
    }),
    { signal },
  );

  // Keys work when the page makes the canvas focusable and the reader tabs to it. After a mouse click
  // the arrows still scroll the page.
  canvas.addEventListener(
    "keydown",
    (e) => {
      if (!canvas.matches(":focus-visible") || e.ctrlKey || e.metaKey || e.altKey) return;
      const keys: Record<string, () => void> = {
        ArrowLeft: () => target.rotateBy(0, -6),
        ArrowRight: () => target.rotateBy(0, 6),
        ArrowUp: () => target.rotateBy(5, 0),
        ArrowDown: () => target.rotateBy(-5, 0),
        "+": () => target.zoomBy(1.25),
        "=": () => target.zoomBy(1.25),
        "-": () => target.zoomBy(0.8),
        "0": () => target.reset(),
      };
      const run = keys[e.key];
      if (!run) return;
      e.preventDefault();
      run();
    },
    { signal },
  );

  return () => {
    abort.abort();
    canvas.style.touchAction = styles.touchAction;
    canvas.style.cursor = styles.cursor;
  };
}
