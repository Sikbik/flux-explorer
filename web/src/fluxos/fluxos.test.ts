import { describe, expect, it } from "vitest";
import { parseApp, parseApps, parseCapacity, parseInstances, parseMessages } from "./api";
import { expiryHeight, groupBy, matchApps, places, resources } from "./apps";
import { cores, memory, timeLeft } from "./format";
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

describe("apps", () => {
  it("expires when FluxOS says, stretching what reaches past proof of node", () => {
    expect(expiryHeight(1_000_000, 22_000)).toBe(1_022_000);
    expect(expiryHeight(2_010_000, 22_000)).toBe(2_020_000 + 12_000 * 4);
    expect(expiryHeight(3_000_000, null)).toBe(3_088_000);
    expect(expiryHeight(1_500_000, null)).toBe(1_522_000);
  });

  it("adds up what a copy reserves, and keeps only what is safe", () => {
    const app = parseApp({
      name: "site",
      owner: "1abc",
      version: 8,
      height: 3_000_000,
      staticip: true,
      contacts: ["someone@example.com"],
      compose: [
        {
          name: "web",
          repotag: "nginx:1",
          cpu: 0.5,
          ram: 300,
          hdd: 2,
          ports: [31000, "31001"],
          domains: ["www.example.org", "not a domain", ""],
          environmentParameters: ["KEY=1"],
          commands: ["x"],
        },
        { repotag: "redis", cpu: 0.2, ram: 200, hdd: 1 },
      ],
    });
    expect(resources(app)).toEqual({ cores: 0.7, ramMb: 500, hddGb: 3 });
    expect(app.components[0]).toMatchObject({ ports: [31000, 31001], domains: ["www.example.org"] });
    expect(app.components[1]!.name).toBe("site");
    expect(JSON.stringify(app)).not.toMatch(/KEY|example\.com|commands/);
    expect(resources(parseApp({ name: "p", enterprise: "x", compose: [] }))).toBeNull();
  });

  it("writes node addresses as the node list does, and groups instances", () => {
    const instances = parseInstances([
      { name: "a", ip: "1.2.3.4:16127", runningSince: "2026-12-01T00:00:00.000Z" },
      { name: "b", ip: "1.2.3.4:16127", broadcastedAt: "2026-12-02T00:00:00.000Z" },
      { name: "a", ip: "5.6.7.8:16147" },
      { name: "", ip: "9.9.9.9" },
    ]);
    expect(instances.map((i) => [i.name, i.ip, i.since])).toEqual([
      ["a", "1.2.3.4", 1_796_083_200],
      ["b", "1.2.3.4", 1_796_169_600],
      ["a", "5.6.7.8:16147", null],
    ]);
    expect([...groupBy(instances, "ip").keys()]).toEqual(["1.2.3.4", "5.6.7.8:16147"]);
    expect(groupBy(instances, "name").get("a")).toHaveLength(2);
  });

  it("reads location rules", () => {
    expect(places(["acEU", "acNA_US", "acNA_US_New York", "a!cAS_CN", "acEU_ALL", "junk"])).toEqual({
      only: ["Europe", "United States", "New York, United States", "Europe"],
      never: ["China"],
    });
  });

  it("lists registrations newest first and drops broken rows", () => {
    const txid = "ab".repeat(32);
    expect(
      parseMessages([
        { type: "fluxappregister", height: 5, txid, valueSat: 100, timestamp: 1000 },
        { type: "fluxappupdate", height: 9, txid, valueSat: 250.4, timestamp: 2000 },
        { type: "fluxappupdate", height: 0, txid },
        { type: "fluxappupdate", height: 3, txid: "nope" },
      ]),
    ).toEqual([
      { update: true, height: 9, txid, paid: "250", time: 2 },
      { update: false, height: 5, txid, paid: "100", time: 1 },
    ]);
  });
});

describe("app figures", () => {
  it("writes memory and cores as people do", () => {
    expect(memory(500)).toBe("500 MB");
    expect(memory(2000)).toBe("2 GB");
    expect(memory(1500)).toBe("1.5 GB");
    expect(cores(1)).toBe("1 core");
    expect(cores(0.5)).toBe("0.5 cores");
    expect(cores(4.000001)).toBe("4 cores");
  });

  it("counts the time left in the unit that says something", () => {
    expect(timeLeft(0)).toBe("expired");
    expect(timeLeft(60)).toBe("under an hour");
    expect(timeLeft(120 * 20)).toBe("20 h");
    expect(timeLeft(2880 * 20)).toBe("20 days");
    expect(timeLeft(2880 * 200)).toBe("6 months");
  });
});

describe("app names", () => {
  const apps = ["minecraft", "mine", "bedrockmine", "globalping"].map((name) => ({ name }));
  it("puts the exact name first, then names that start with it", () => {
    expect(matchApps(apps, "Mine", 10).map((a) => a.name)).toEqual(["mine", "minecraft", "bedrockmine"]);
    expect(matchApps(apps, "mine", 2).map((a) => a.name)).toEqual(["mine", "minecraft"]);
    expect(matchApps(apps, "", 10)).toEqual([]);
  });
});
