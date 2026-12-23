import { type RefObject, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { useSettings } from "./settings";

function subscribeMedia(query: string) {
  return (onChange: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  };
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    subscribeMedia(query),
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** A phone's width, where a long list is part of the page rather than a box with a scroll of its own. */
export const usePhone = (): boolean => useMediaQuery("(max-width: 720px)");

/** True when motion should be reduced, from the system setting or the in-app switch. */
export function useReducedMotion(): boolean {
  const setting = useSettings((s) => s.motion);
  const system = useMediaQuery("(prefers-reduced-motion: reduce)");
  return setting === "reduced" || (setting === "system" && system);
}

export function useElementSize<T extends Element>(ref: RefObject<T | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

export function useOnScreen<T extends Element>(ref: RefObject<T | null>, rootMargin = "200px"): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false), { rootMargin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, rootMargin]);
  return visible;
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
    () => document.visibilityState === "visible",
    () => true,
  );
}

/**
 * A search field kept in step with the address bar: it shows what is typed at once, the address bar follows
 * when typing pauses, and a link or the back button fills the field again.
 */
export function useUrlText(inUrl: string | undefined, write: (text: string | undefined) => void) {
  const [text, setText] = useState(inUrl ?? "");
  const written = useRef(inUrl ?? "");
  const onPause = useEffectEvent(write);
  useEffect(() => {
    const next = inUrl ?? "";
    if (next !== written.current) {
      written.current = next;
      setText(next);
    }
  }, [inUrl]);
  useEffect(() => {
    if (text === written.current) return;
    const timer = setTimeout(() => {
      written.current = text;
      onPause(text || undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);
  return [text, setText] as const;
}
