import { describe, expect, it } from "vitest";
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS } from "@/chain/protocol";
import { Camera } from "./camera";
import { bodyScale } from "./gl/renderer";
import { Labels, type Rect } from "./labels";
import { fleetsOf, footprint, namesakes, starName } from "./look";
import type { Palette } from "./palette";
import { Scene } from "./scene";
import { Session } from "./session";
import { type Payment, sourceOf } from "./testkit";
import { CROWD } from "./walk";

const palette = new Proxy({}, { get: (_, name) => (name === "fonts" ? {} : [0, 0, 0]) }) as Palette;

interface Circumstances {
  /** these are paid for a FluxNode */
  operators?: string[];
  /** somebody looks at this one */
  selected?: string;
  width?: number;
  height?: number;
  limit?: number;
  /** where other text is */
  taken?: Rect[];
  /** the data source knows with how many others everybody deals */
  graphs?: boolean;
  /** draw first with this one at the edge of the view, where it can be while the view is still coming to rest */
  cramped?: string;
}

/** The names a map shows, in order of importance, with the room each of them and its star take. */
async function namesOn(
  payments: Payment[],
  { operators = [], selected, width = 1000, height = 700, limit = 64, taken = [], graphs, cramped }: Circumstances = {},
) {
  const source = sourceOf(payments, { adds: true, graphs });
  const axis = width < height ? "y" : "x";
  const session = new Session({ source, focus: "A", axis, trace: { hops: 1, way: "both" } });
  session.setFleets(fleetsOf(operators.map((address) => ({ address, tier: "nimbus" }))));
  await session.open("A");
  await session.arrived;
  if (selected) session.select({ type: "star", id: selected });
  const scene = new Scene(palette);
  scene.apply(session.getSnapshot());
  for (let t = 0; t < 4; t += 1 / 60) scene.update(1 / 60);
  const camera = Object.assign(new Camera(), { width, height });
  Object.assign(camera, camera.viewOf(scene.bounds()!));

  const names: { id: string; amount?: string; box: Rect; star: Rect }[] = [];
  const ctx = {
    // Every character is six pixels wide.
    measureText: (text: string) => ({ width: text.length * 6 }),
    strokeText: () => {},
    fillText: (text: string, x: number, y: number) => {
      const actor = [...scene.stars.values()].find(({ id }) => starName(id) === text);
      if (!actor) {
        if (text.endsWith("FLUX")) names.at(-1)!.amount = text;
        return;
      }
      const at = camera.toScreen(actor);
      const r = footprint(actor.radius, actor.fleet, actor.size) * bodyScale(camera.zoom) * 0.8;
      names.push({
        id: actor.id,
        box: { x0: x, x1: x + text.length * 6, y0: y - 9, y1: y + 2 },
        star: { x0: at.x - r, x1: at.x + r, y0: at.y - r, y1: at.y + r },
      });
    },
  } as unknown as CanvasRenderingContext2D;
  const labels = new Labels(palette);
  const draw = () => labels.draw(ctx, { scene, camera, dt: 0, limit, taken, announcements: [], instantly: true });
  if (cramped) {
    const rest = camera.x;
    camera.x += (camera.toScreen(scene.stars.get(cramped)!).x - 20) / camera.zoom;
    draw();
    camera.x = rest;
    names.length = 0;
  }
  draw();
  return names;
}

const overlap = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

describe("Labels", () => {
  it("go first to the two the centre dealt with most, and then to landmarks", async () => {
    const payments: Payment[] = [
      ["A", "node operator", 800],
      ["A", "largest one", 1000],
      ["A", "second one", 900],
      [DEV_FUND_ADDRESS, "A", 1],
    ];
    const names = await namesOn(payments, { operators: ["node operator"], limit: 4 });
    expect(names.map(({ id }) => id)).toEqual(["A", "largest one", "second one", DEV_FUND_ADDRESS]);
  });

  it("keep the centre's off the money that runs in and out", async () => {
    const payments: Payment[] = [
      ["payer", "A", 5],
      ["A", "payee", 5],
    ];
    const [wide] = await namesOn(payments);
    expect(wide!.box.y0).toBeGreaterThan(wide!.star.y1);
    // On a tall screen it runs downwards.
    const [tall] = await namesOn(payments, { width: 400, height: 900 });
    expect(tall!.box.x0).toBeGreaterThan(tall!.star.x1);
  });

  it("go to what is selected before anything else, and then to the trail that leads there", async () => {
    const payments = Array.from({ length: 12 }, (_, i): Payment => ["A", `partner ${i}`, 1000 / (i + 1)]);
    const names = await namesOn(payments, { selected: "partner 11", limit: 3 });
    expect(names.map(({ id }) => id)).toEqual(["partner 11", "A", "partner 0"]);
  });

  it("never lie over each other, nor over a star that matters more", async () => {
    // A crowd, in the room a phone has.
    const crowd = Array.from({ length: 26 }, (_, i): Payment => {
      const flux = 1000 / (i + 1);
      return i % 3 ? ["A", `partner ${i}`, flux] : [`partner ${i}`, "A", flux];
    });
    const names = await namesOn(crowd, { width: 390, height: 420 });
    expect(names.length).toBeGreaterThan(7);
    expect(names.slice(0, 5).map(({ id }) => id)).toEqual(["A", "partner 0", "partner 1", "partner 2", "partner 3"]);
    for (const [i, { id, box }] of names.entries()) {
      const covered = names.slice(0, i).filter((other) => overlap(box, other.box) || overlap(box, other.star));
      expect([id, covered.map((other) => other.id)]).toEqual([id, []]);
    }
  });

  it("keep off the dots around a busy star, and off the frame of a landmark", async () => {
    const crowd = Array.from({ length: CROWD + 1 }, (_, i): Payment => [`c${i}`, "hub", 1]);
    const gapOf = async (id: string, payments: Payment[]) => {
      const { box, star } = (await namesOn(payments, { graphs: true })).find((one) => one.id === id)!;
      return Math.max(box.x0 - star.x1, star.x0 - box.x1, box.y0 - star.y1, star.y0 - box.y1);
    };
    const usual = await gapOf("hub", [["A", "hub", 5]]);
    expect(await gapOf("hub", [["A", "hub", 5], ...crowd])).toBeGreaterThan(usual + 4);
    expect(await gapOf(DEV_FUND_ADDRESS, [["A", DEV_FUND_ADDRESS, 5]])).toBeGreaterThan(usual + 2);
  });

  it("tell apart those that have the same role", async () => {
    const [one, other] = APP_PAYMENT_ADDRESSES.map(({ address }) => address) as [string, string];
    const names = namesakes([one, DEV_FUND_ADDRESS, other, "somebody"]);
    expect(Object.fromEntries(names)).toEqual({
      [one]: `FluxOS app payments (${one.slice(0, 5)}…)`,
      [other]: `FluxOS app payments (${other.slice(0, 5)}…)`,
    });
    expect(namesakes([one, DEV_FUND_ADDRESS]).size).toBe(0);
  });

  it("do not stay on a side the edge of the view pushed them to", async () => {
    const beside = async (circumstances: Circumstances) => {
      const names = await namesOn([["payer", "A", 5]], circumstances);
      const { box, star } = names.find(({ id }) => id === "payer")!;
      return box.x1 <= star.x0 ? "left" : box.x0 >= star.x1 ? "right" : "above or below";
    };
    expect(await beside({})).toBe("left");
    expect(await beside({ cramped: "payer" })).toBe("left");
  });

  it("leave out the amount where there is only room for a name", async () => {
    const payments: Payment[] = [["A", "partner", 5]];
    const [, roomy] = await namesOn(payments);
    expect(roomy).toMatchObject({ id: "partner", amount: "5 FLUX" });
    // Other text above and below leaves a strip of 16 pixels beside the star.
    const line = (roomy!.star.y0 + roomy!.star.y1) / 2;
    const above = { x0: 0, y0: 0, x1: 1000, y1: line - 8 };
    const below = { x0: 0, y0: line + 8, x1: 1000, y1: 700 };
    const [, tight] = await namesOn(payments, { taken: [above, below] });
    expect(tight).toMatchObject({ id: "partner" });
    expect(tight!.amount).toBeUndefined();
  });
});
