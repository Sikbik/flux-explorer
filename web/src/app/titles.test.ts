import { describe, expect, it } from "vitest";
import { titleFor } from "./titles";

describe("titleFor", () => {
  it("names the site alone on the front page and on unknown paths", () => {
    expect(titleFor("/")).toBe("Flux Explorer");
    expect(titleFor("/nowhere")).toBe("Flux Explorer");
  });

  it("survives a badly escaped path", () => {
    expect(titleFor("/block/%E0%A4%A")).toBe("Block %E0%A4%A · Flux Explorer");
  });

  it("names sections", () => {
    expect(titleFor("/nodes")).toBe("FluxNodes · Flux Explorer");
    expect(titleFor("/rich-list")).toBe("Rich list · Flux Explorer");
  });

  it("names what a detail page shows, cutting long ids", () => {
    expect(titleFor("/block/3234077")).toBe("Block 3,234,077 · Flux Explorer");
    expect(titleFor("/address/t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX")).toBe("Address t1NTP7K6…UAnRsX · Flux Explorer");
    expect(titleFor("/constellation/t3hPu1YDeGUCp8m7BQCnnNUmRMJBa5RadyA")).toBe(
      "Constellation of t3hPu1YD…5RadyA · Flux Explorer",
    );
  });
});
