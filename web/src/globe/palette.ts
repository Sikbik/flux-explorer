/**
 * The globe's colours are the design tokens (src/design/tokens.css), read from the canvas so a theme
 * change needs no second copy. The fallbacks repeat the tokens for pages without them.
 */
import { Color } from "three/webgpu";

const TOKENS = {
  void: ["--void", "#03050a"],
  blue900: ["--accent-900", "#061843"],
  blue800: ["--accent-800", "#0e2c71"],
  blue700: ["--accent-700", "#1b44a3"],
  blue600: ["--accent-600", "#2b61d1"],
  blue500: ["--accent-500", "#4f7ad4"],
  blue400: ["--accent-400", "#86a1da"],
  blue200: ["--accent-200", "#cedaf0"],
  cumulus: ["--tier-cumulus", "#36d3ff"],
  nimbus: ["--tier-nimbus", "#c77dff"],
  stratus: ["--tier-stratus", "#ffc857"],
} as const;

/** Linear-light colours, ready for shaders. */
export type Palette = Record<keyof typeof TOKENS, Color>;

export function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const read = ([token, fallback]: readonly [string, string]) => {
    const value = style.getPropertyValue(token).trim();
    return new Color(/^#[0-9a-f]{6}$/i.test(value) ? value : fallback);
  };
  return Object.fromEntries(Object.entries(TOKENS).map(([name, token]) => [name, read(token)])) as Palette;
}
