import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BALANCE_HOSTS } from "@/fusion/balances";
import { PUBLIC_PLACES } from "./sources/public";

it("asks only where the server's policy lets the browser go", () => {
  const server = readFileSync(new URL("../../../server/crates/response/src/lib.rt", import.meta.url), "utf8");
  const allowed = /connect-src ([^;"]*)[;"]/.exec(server.replaceAll(/\\\n\s*/g, ""))?.[1]?.split(" ") ?? [];
  const needed = [...PUBLIC_PLACES, ...BALANCE_HOSTS, "https://fusion.runonflux.io"];
  expect(needed.filter((place) => !allowed.includes(place))).toEqual([]);
  // And nothing that it no longer asks.
  expect(allowed.filter((place) => place !== "'self'" && !needed.includes(place))).toEqual([]);
});
