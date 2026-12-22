/** Saves the map as a picture that explains itself: what it shows, when, and what it is built from. */
import { css } from "./palette";
import type { Stage } from "./stage";

export interface Caption {
  title: string;
  /** facts about the map, on one line where there is room */
  facts: string[];
  /** colour key for the two directions */
  received: string;
  sent: string;
  notes: string[];
}

/** Sharp enough to enlarge, small enough to share. */
const PIXELS = 6e6;
const MARGIN = 32;
const LINE = 16;

export async function mapImage(stage: Stage, caption: Caption): Promise<Blob> {
  const { palette, camera } = stage;
  const { fonts } = palette;
  const { width, height } = camera;
  const room = width - 2 * MARGIN;

  // Measured first, so the map can keep clear of the text.
  const pen = document.createElement("canvas").getContext("2d")!;
  const small = `400 12px ${fonts.mono}`;
  const plain = `400 11px ${fonts.body}`;
  const key = `400 12px ${fonts.body}`;
  const measure = (font: string, text: string) => {
    pen.font = font;
    return pen.measureText(text).width;
  };
  const titleSize = Math.min(26, (26 * room) / measure(`300 26px ${fonts.display}`, caption.title));
  const facts = wrap(caption.facts, "   ", room, (text) => measure(small, text));
  const notes = caption.notes.flatMap((note) => wrap(note.split(" "), " ", room, (text) => measure(plain, text)));
  const swatches = [
    { color: palette.received, text: caption.received },
    { color: palette.sent, text: caption.sent },
  ];
  const oneRow = swatches.reduce((sum, { text }) => sum + 58 + measure(key, text), 0) < room;
  const top = 78 + facts.length * LINE;
  const foot = 26 + notes.length * LINE + (oneRow ? 1 : 2) * 20;

  const picture = stage.picture(PIXELS, { top: top + 14, bottom: foot + 14, left: MARGIN, right: MARGIN }, [
    { x0: 0, y0: 0, x1: MARGIN + Math.max(...facts.map((line) => measure(small, line)), room * 0.4), y1: top },
    { x0: 0, y0: height - foot, x1: MARGIN + Math.max(...notes.map((line) => measure(plain, line))), y1: height },
  ]);
  const ctx = picture.canvas.getContext("2d")!;
  ctx.setTransform(picture.scale, 0, 0, picture.scale, 0, 0);
  ctx.globalAlpha = 1;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  const shade = (y0: number, y1: number, alpha: number) => {
    const gradient = ctx.createLinearGradient(0, y0, 0, y1);
    gradient.addColorStop(0, css(palette.void, alpha));
    gradient.addColorStop(1, css(palette.void, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, Math.min(y0, y1), width, Math.abs(y1 - y0));
  };
  shade(0, top + 24, 0.8);
  shade(height, height - foot - 24, 0.9);
  const write = (text: string, font: string, color: string, x: number, y: number, spacing = "0px") => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.letterSpacing = spacing;
    ctx.fillText(text, x, y);
    ctx.letterSpacing = "0px";
  };

  write("FLUX EXPLORER  CONSTELLATION", `600 11px ${fonts.mono}`, css(palette.text3), MARGIN, 40, "2.2px");
  write(caption.title, `300 ${titleSize}px ${fonts.display}`, css(palette.text1), MARGIN, 72);
  facts.forEach((line, i) => {
    write(line, small, css(palette.text3), MARGIN, 93 + i * LINE);
  });

  let x = MARGIN;
  let y = height - foot + 12;
  for (const { color, text } of swatches) {
    ctx.fillStyle = css(color);
    ctx.fillRect(x, y - 5, 22, 2);
    write(text, key, css(palette.text2), x + 30, y);
    if (oneRow) x += 58 + measure(key, text);
    else y += 20;
  }
  notes.forEach((line, i) => {
    write(line, plain, css(palette.text3), MARGIN, height - 22 - (notes.length - 1 - i) * LINE);
  });

  return new Promise((resolve, reject) => {
    picture.canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be made"))),
      "image/png",
    );
  });
}

/** Joins parts into as few lines as fit. */
function wrap(parts: readonly string[], glue: string, room: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const longer = lines.length > 0 ? `${lines.at(-1)}${glue}${part}` : part;
    if (lines.length > 0 && measure(longer) <= room) lines[lines.length - 1] = longer;
    else lines.push(part);
  }
  return lines;
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
