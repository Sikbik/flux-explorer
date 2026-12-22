import { describe, expect, it } from "vitest";
import { parseApps, parseCapacity } from "./api";
import { speedHistogram, topImages, totals, versionCounts } from "./summary";

const node = (tier: string, cores: number, down: number, version = "8.26.0") => ({
  benchmark: { bench: { status: tier, cores, ram: 8, totalstorage: 200, download_speed: down, upload_speed: down } },
  apps: { resources: { appsCpusLocked: 1.5, appsRamLocked: 2000, appsHddLocked: 20 } },
  flux: { version },
});

describe("FluxOS figures", () => {
  it("parses capacity and converts reserved memory to gigabytes", () => {
    const nodes = parseCapacity([node("CUMULUS", 4, 50), node("STRATUS", 16, 2000, "8.25.0"), { benchmark: {} }]);
    expect(nodes).toHaveLength(2);
    expect(totals(nodes)).toMatchObject({ cores: 20, ramGb: 16, reservedRamGb: 4, reservedCores: 3 });
    expect(speedHistogram(nodes)).toEqual([1, 0, 0, 0, 1]);
    expect(versionCounts(nodes)).toEqual([
      { version: "8.26.0", nodes: 1 },
      { version: "8.25.0", nodes: 1 },
    ]);
  });

  it("keeps only safe fields of app specifications", () => {
    const apps = parseApps([
      {
        name: "web",
        height: 10,
        instances: 3,
        compose: [{ repotag: "nginx:1.27", environmentParameters: ["SECRET=1"], repoauth: "x" }],
      },
      { name: "old", height: 5, repotag: "ghcr.io/a/b:latest", instances: 0 },
      { name: "hidden", height: 7, enterprise: "abc", compose: [], instances: 5 },
    ]);
    expect(JSON.stringify(apps)).not.toContain("SECRET");
    expect(apps.map((a) => [a.name, a.images, a.private, a.instances])).toEqual([
      ["web", ["nginx"], false, 3],
      ["old", ["ghcr.io/a/b"], false, 3],
      ["hidden", [], true, 5],
    ]);
    expect(topImages(apps, 1)).toEqual([{ image: "ghcr.io/a/b", instances: 3, apps: 1 }]);
  });
});
