/** What the app specifications and running instances mean together. */
import { PON_HEIGHT } from "@/chain/protocol";
import type { AppInfo, AppInstance } from "./api";

/** FluxOS's default term, in blocks, when blocks were two minutes apart. */
const TERM = 22_000;

/**
 * The block an app expires at, as FluxOS computes it: blocks have come four times as often since proof of node,
 * so the part of an older term that reaches past it is stretched fourfold.
 */
export function expiryHeight(height: number, expire: number | null): number {
  const end = height + (expire || (height >= PON_HEIGHT ? TERM * 4 : TERM));
  return height < PON_HEIGHT && end > PON_HEIGHT ? PON_HEIGHT + (end - PON_HEIGHT) * 4 : end;
}

export interface Resources {
  cores: number;
  ramMb: number;
  hddGb: number;
}

/** What one running copy reserves; unknown for private specifications. */
export function resources(app: Pick<AppInfo, "private" | "components">): Resources | null {
  if (app.private || app.components.length === 0) return null;
  const sum = { cores: 0, ramMb: 0, hddGb: 0 };
  for (const c of app.components) {
    sum.cores += c.cpu;
    sum.ramMb += c.ramMb;
    sum.hddGb += c.hddGb;
  }
  return sum;
}

export function groupBy(instances: readonly AppInstance[], key: "name" | "ip"): Map<string, AppInstance[]> {
  const groups = new Map<string, AppInstance[]>();
  for (const instance of instances) {
    const group = groups.get(instance[key]);
    if (group) group.push(instance);
    else groups.set(instance[key], [instance]);
  }
  return groups;
}

/** The address FluxOS gives every app. */
export const appUrl = (name: string): string => `https://${name.toLowerCase()}.app.runonflux.io`;

const CONTINENTS: Record<string, string> = {
  AF: "Africa",
  AN: "Antarctica",
  AS: "Asia",
  EU: "Europe",
  NA: "North America",
  OC: "Oceania",
  SA: "South America",
};

const countries = new Intl.DisplayNames(["en"], { type: "region" });

function countryName(code: string): string {
  try {
    return countries.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * FluxOS location codes read "ac" + continent[_country[_region]] for where an app may run, and "a!c" + the
 * same for where it may not.
 */
export function places(codes: readonly string[]): { only: string[]; never: string[] } {
  const only: string[] = [];
  const never: string[] = [];
  for (const code of codes) {
    const match = /^a(!?)c([A-Z]{2})(?:_([A-Z]{2}|ALL))?(?:_(.+))?$/.exec(code);
    if (!match) continue;
    const [, not, continent = "", country, region] = match;
    let name = CONTINENTS[continent] ?? continent;
    if (country && country !== "ALL") {
      name = countryName(country);
      if (region && region !== "ALL") name = `${region}, ${name}`;
    }
    (not ? never : only).push(name);
  }
  return { only, never };
}

/** Apps whose name holds `needle`, the closest first: the whole name, then its start, then anywhere. */
export function matchApps<T extends Pick<AppInfo, "name">>(apps: readonly T[], needle: string, limit: number): T[] {
  const wanted = needle.toLowerCase();
  if (!wanted) return [];
  const rank = (name: string) => (name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2);
  return apps
    .map((app) => ({ app, name: app.name.toLowerCase() }))
    .filter(({ name }) => name.includes(wanted))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ app }) => app);
}
