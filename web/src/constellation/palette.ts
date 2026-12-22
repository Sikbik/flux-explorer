/**
 * The map's colours are the design tokens (src/design/tokens.css), read from the page so there is no
 * second copy to keep in step. The fallbacks repeat the tokens for pages that do not load them.
 *
 * White is attention: the centre and the selection. Blue is money arriving at the star in question,
 * the warm second chart colour is money leaving it. Tier colours appear on FluxNodes only.
 */
const TOKENS = {
  void: ["--void", "#03050a"],
  surface1: ["--surface-1", "#0d1119"],
  surface3: ["--surface-3", "#1f2531"],
  text1: ["--text-1", "#ffffff"],
  text2: ["--text-2", "#d5d8de"],
  text3: ["--text-3", "#9aa1ad"],
  blue900: ["--accent-900", "#061843"],
  blue800: ["--accent-800", "#0e2c71"],
  blue700: ["--accent-700", "#1b44a3"],
  blue600: ["--accent-600", "#2b61d1"],
  blue500: ["--accent-500", "#4f7ad4"],
  blue400: ["--accent-400", "#86a1da"],
  blue300: ["--accent-300", "#abbee4"],
  blue200: ["--accent-200", "#cedaf0"],
  received: ["--viz-1", "#4f7ad4"],
  sent: ["--viz-2", "#e2684a"],
  cumulus: ["--tier-cumulus", "#36d3ff"],
  nimbus: ["--tier-nimbus", "#c77dff"],
  stratus: ["--tier-stratus", "#ffc857"],
} as const;

export type Rgb = readonly [number, number, number];
export type ColorName = keyof typeof TOKENS;
export type Palette = Record<ColorName, Rgb> & {
  fonts: { display: string; mono: string; body: string };
};

const parse = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as never;

export function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const read = (token: string, fallback: string) => style.getPropertyValue(token).trim() || fallback;
  const colors = Object.fromEntries(
    Object.entries(TOKENS).map(([name, [token, fallback]]) => {
      const value = read(token, fallback);
      return [name, parse(/^#[0-9a-f]{6}$/i.test(value) ? value : fallback)];
    }),
  ) as Record<ColorName, Rgb>;
  return {
    ...colors,
    fonts: {
      display: read("--font-display", "system-ui, sans-serif"),
      body: read("--font-body", "system-ui, sans-serif"),
      mono: read("--font-mono", "ui-monospace, monospace"),
    },
  };
}

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** The canvas asks for the same few colours in every frame. */
const opaque = new WeakMap<Rgb, string>();

export function css(color: Rgb, alpha = 1): string {
  const known = alpha === 1 ? opaque.get(color) : undefined;
  if (known) return known;
  const text = `rgb(${color.map((part) => Math.round(part * 255)).join(" ")} / ${alpha})`;
  if (alpha === 1) opaque.set(color, text);
  return text;
}
