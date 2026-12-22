/**
 * The Flux cloud above the chain: what FluxNodes offer and what apps run on them, as published by
 * FluxOS. This is not chain data, so it lives outside the chain data sources.
 *
 * App specifications can carry environment variables, commands and registry credentials. Only the
 * fields mapped here ever leave this module.
 */
import type { Tier } from "@/data/contract";

const STATS = "https://stats.runonflux.io";
const API = "https://api.runonflux.io";

const CAPACITY_FIELDS = [
  "ip",
  "benchmark.bench.status",
  "benchmark.bench.cores",
  "benchmark.bench.ram",
  "benchmark.bench.totalstorage",
  "benchmark.bench.download_speed",
  "benchmark.bench.upload_speed",
  "apps.resources",
  "flux.version",
];

/** One FluxNode's benchmark and the share of it apps have reserved. */
export interface NodeCapacity {
  /** "a.b.c.d[:port]", as the node registry states it */
  ip: string;
  /** the tier its hardware qualified for */
  tier: Tier | null;
  cores: number;
  ramGb: number;
  storageGb: number;
  /** megabits per second */
  down: number;
  up: number;
  reservedCores: number;
  reservedRamGb: number;
  reservedStorageGb: number;
  fluxos: string | null;
}

export interface AppInfo {
  name: string;
  description: string;
  /** block the current specification was registered at */
  height: number;
  instances: number;
  /** container images without tags; empty for private (enterprise) specifications */
  images: string[];
  private: boolean;
}

type Json = Record<string, unknown>;

const object = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
const number = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

const TIER_NAMES: Record<string, Tier> = { CUMULUS: "cumulus", NIMBUS: "nimbus", STRATUS: "stratus" };

export function parseCapacity(rows: unknown[]): NodeCapacity[] {
  return rows
    .map((row) => {
      const bench = object(object(object(row).benchmark).bench);
      const reserved = object(object(object(row).apps).resources);
      return {
        ip: text(object(row).ip),
        tier: TIER_NAMES[text(bench.status)] ?? null,
        cores: number(bench.cores),
        ramGb: number(bench.ram),
        storageGb: number(bench.totalstorage),
        down: number(bench.download_speed),
        up: number(bench.upload_speed),
        reservedCores: number(reserved.appsCpusLocked),
        reservedRamGb: number(reserved.appsRamLocked) / 1000,
        reservedStorageGb: number(reserved.appsHddLocked),
        fluxos: text(object(object(row).flux).version) || null,
      };
    })
    .filter((n) => n.cores > 0);
}

const imageName = (repotag: string): string => repotag.replace(/:[^/:]*$/, "");

export function parseApps(rows: unknown[]): AppInfo[] {
  return rows
    .map((row) => {
      const app = object(row);
      // Versions 1 to 3 describe their single container at the top level.
      const compose = Array.isArray(app.compose) ? app.compose : [app];
      const images = compose.map((c) => imageName(text(object(c).repotag))).filter(Boolean);
      return {
        name: text(app.name),
        description: text(app.description).slice(0, 160),
        height: number(app.height),
        instances: number(app.instances) || 3,
        images,
        private: images.length === 0 && text(app.enterprise).length > 0,
      };
    })
    .filter((a) => a.name);
}

async function fetchList(url: string, signal?: AbortSignal): Promise<unknown[]> {
  const response = await fetch(url, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`FluxOS answered ${response.status}`);
  const body = object(await response.json());
  if (body.status !== "success" || !Array.isArray(body.data)) throw new Error("FluxOS sent an unexpected answer");
  return body.data;
}

export const fetchCapacity = async (signal?: AbortSignal): Promise<NodeCapacity[]> =>
  parseCapacity(await fetchList(`${STATS}/fluxinfo?projection=${CAPACITY_FIELDS.join(",")}`, signal));

export const fetchApps = async (signal?: AbortSignal): Promise<AppInfo[]> =>
  parseApps(await fetchList(`${API}/apps/globalappsspecifications`, signal));
