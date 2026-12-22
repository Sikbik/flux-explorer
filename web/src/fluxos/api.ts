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

/** One container of an app, as far as it is safe to show. */
export interface AppComponent {
  name: string;
  /** the image without its tag */
  image: string;
  cpu: number;
  ramMb: number;
  hddGb: number;
  /** ports open to the world */
  ports: number[];
  /** the owner's own domains */
  domains: string[];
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
  /** the owner's Flux ID */
  owner: string;
  version: number;
  /** how long it was paid for, in blocks; null for the default term */
  expire: number | null;
  /** the message that set this specification */
  hash: string;
  staticIp: boolean;
  /** where it may and may not run, as FluxOS location codes */
  geolocation: string[];
  /** empty for private specifications */
  components: AppComponent[];
}

/** One running copy of an app. */
export interface AppInstance {
  name: string;
  /** the node, written as the node list states it */
  ip: string;
  /** unix seconds; null if the node did not say */
  since: number | null;
}

/** A registration or update of an app, as recorded by FluxOS. */
export interface AppMessage {
  update: boolean;
  height: number;
  txid: string;
  /** zatoshis paid with it */
  paid: string;
  /** unix seconds */
  time: number;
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

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

function parseComponent(row: unknown, fallback: string): AppComponent {
  const c = object(row);
  return {
    name: text(c.name) || fallback,
    image: imageName(text(c.repotag)),
    cpu: number(c.cpu),
    ramMb: number(c.ram),
    hddGb: number(c.hdd),
    ports: list(c.ports)
      .map(Number)
      .filter((port) => Number.isInteger(port) && port > 0 && port < 65536),
    domains: list(c.domains)
      .map((d) => text(d).trim())
      .filter((d) => HOSTNAME.test(d)),
  };
}

/** Picks the safe fields of one specification. Environment variables, commands and the like never leave here. */
export function parseApp(row: unknown): AppInfo {
  const app = object(row);
  // Versions 1 to 3 describe their single container at the top level.
  const compose = Array.isArray(app.compose) ? app.compose : [app];
  const components = compose.map((c) => parseComponent(c, text(app.name))).filter((c) => c.image);
  return {
    name: text(app.name),
    description: text(app.description).slice(0, 400),
    height: number(app.height),
    instances: number(app.instances) || 3,
    images: components.map((c) => c.image),
    private: components.length === 0 && text(app.enterprise).length > 0,
    owner: text(app.owner),
    version: number(app.version),
    expire: number(app.expire) || null,
    hash: text(app.hash),
    staticIp: app.staticip === true,
    geolocation: list(app.geolocation).map(text).filter(Boolean),
    components,
  };
}

export const parseApps = (rows: unknown[]): AppInfo[] => rows.map(parseApp).filter((a) => a.name);

const seconds = (v: unknown): number | null => {
  const at = Date.parse(text(v));
  return Number.isFinite(at) ? Math.floor(at / 1000) : null;
};

/** FluxOS writes the default port out; the node list leaves it off. */
export const nodeAddress = (ip: string): string => ip.replace(/:16127$/, "");

export function parseInstances(rows: unknown[]): AppInstance[] {
  return rows
    .map((row) => {
      const instance = object(row);
      return {
        name: text(instance.name),
        ip: nodeAddress(text(instance.ip)),
        since: seconds(instance.runningSince) ?? seconds(instance.broadcastedAt),
      };
    })
    .filter((i) => i.name && i.ip);
}

export function parseMessages(rows: unknown[]): AppMessage[] {
  return rows
    .map((row) => {
      const message = object(row);
      return {
        update: text(message.type).includes("update"),
        height: number(message.height),
        txid: text(message.txid),
        paid: String(Math.max(0, Math.round(number(message.valueSat)))),
        time: Math.floor(number(message.timestamp) / 1000),
      };
    })
    .filter((m) => m.height > 0 && /^[0-9a-f]{64}$/.test(m.txid))
    .sort((a, b) => b.height - a.height);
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

/** One app's current specification; null if no app has that name (any more). */
export async function fetchApp(name: string, signal?: AbortSignal): Promise<AppInfo | null> {
  const response = await fetch(`${API}/apps/appspecifications/${encodeURIComponent(name)}`, { signal });
  if (!response.ok) throw new Error(`FluxOS answered ${response.status}`);
  const body = object(await response.json());
  if (body.status !== "success") return null;
  const app = parseApp(body.data);
  return app.name ? app : null;
}

/** Where every app runs now. */
export const fetchInstances = async (signal?: AbortSignal): Promise<AppInstance[]> =>
  parseInstances(await fetchList(`${API}/apps/locations`, signal));

/** Where one app runs now. */
export const fetchAppInstances = async (name: string, signal?: AbortSignal): Promise<AppInstance[]> =>
  parseInstances(await fetchList(`${API}/apps/location/${encodeURIComponent(name)}`, signal));

export const fetchAppMessages = async (name: string, signal?: AbortSignal): Promise<AppMessage[]> =>
  parseMessages(await fetchList(`${API}/apps/permanentmessages?appname=${encodeURIComponent(name)}`, signal));
