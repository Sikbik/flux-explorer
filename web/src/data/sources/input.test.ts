import { describe, expect, it } from "vitest";
import type { NodeEntry } from "@/data/contract";
import { findNodes, pageSize, readQuery, requireAddress } from "./input";

const ID = "3363eb77ddaceff7fc201af6124e7da4bbbb308eb3e2bbb22332b143bc048ede";

describe("readQuery", () => {
  it.each([
    ["3234010", { type: "height", height: 3_234_010 }],
    [" #3,234,010 ", { type: "height", height: 3_234_010 }],
    ["t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX", { type: "address", address: "t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX" }],
    ["t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsY", { type: "nothing" }],
    [ID.toUpperCase(), { type: "id", id: ID }],
    [`${ID}:0`, { type: "node", needle: `${ID}:0` }],
    [`COutPoint(${ID}, 12)`, { type: "node", needle: `${ID}:12` }],
    ["192.0.2.7", { type: "node", needle: "192.0.2.7" }],
    ["192.0.2.7:16137", { type: "node", needle: "192.0.2.7:16137" }],
    ["3363eb77dd", { type: "node", needle: "3363eb77dd" }],
    ["ab", { type: "nothing" }],
    ["stratus", { type: "nothing" }],
    ["", { type: "nothing" }],
  ])("reads %j", (text, expected) => {
    expect(readQuery(text)).toEqual(expected);
  });
});

describe("findNodes", () => {
  const nodes = ["192.0.2.7", "192.0.2.7:16137", "192.0.2.70", "192.0.2.71:16127", "198.51.100.1"].map(
    (ip, i) => ({ ip, collateral: `${i}${ID.slice(1)}:${i}` }) as NodeEntry,
  );
  const found = (needle: string) => findNodes(nodes, needle).map((hit) => Number(hit.id[0]));

  it("finds every node at an address, and guesses only from the beginning of one", () => {
    expect(found("192.0.2.7")).toEqual([0, 1]);
    expect(found("192.0.2.7:16137")).toEqual([1]);
    expect(found("192.0.2.")).toEqual([0, 1, 2, 3]);
    expect(found("0.2.7")).toEqual([]);
  });

  it("finds a node by its collateral or the beginning of it", () => {
    expect(found(`2${ID.slice(1)}:2`)).toEqual([2]);
    expect(found(`4${ID.slice(1, 12)}`)).toEqual([4]);
  });
});

it("requireAddress tells shielded addresses from nonsense", () => {
  expect(() => requireAddress("t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX")).not.toThrow();
  expect(() => requireAddress(`zs1${"q".repeat(75)}`)).toThrow(expect.objectContaining({ kind: "unsupported" }));
  expect(() => requireAddress("nonsense")).toThrow(expect.objectContaining({ kind: "invalid" }));
});

it("pageSize stays within bounds", () => {
  expect([undefined, 0, 10, 10.9, 1_000].map((limit) => pageSize(limit, 25, 100))).toEqual([25, 1, 10, 10, 100]);
});
