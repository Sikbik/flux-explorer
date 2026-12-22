import { describe, expect, it } from "vitest";
import { DEV_FUND_ADDRESS } from "@/chain/protocol";
import { parseMapSearch } from "./search";

describe("parseMapSearch", () => {
  it("keeps what makes sense", () => {
    expect(parseMapSearch({ hops: "3", trace: "sources", star: DEV_FUND_ADDRESS })).toEqual({
      hops: 3,
      trace: "sources",
      star: DEV_FUND_ADDRESS,
    });
  });

  it("leaves out what does not", () => {
    const nothing = { hops: undefined, trace: undefined, star: undefined };
    expect(parseMapSearch({})).toEqual(nothing);
    expect(parseMapSearch({ hops: 5, trace: "up", star: "t1short" })).toEqual(nothing);
    expect(parseMapSearch({ hops: 0, trace: 1, star: ["t1"] })).toEqual(nothing);
  });
});
