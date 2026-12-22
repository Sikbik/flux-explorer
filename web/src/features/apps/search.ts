/** What the app directory keeps in the address bar, so a filtered view can be shared. */

export const APP_SORTS = ["new", "copies", "expiring", "largest"] as const;
export type AppSort = (typeof APP_SORTS)[number];

export interface AppsSearch {
  q?: string;
  owner?: string;
  sort?: AppSort;
  show?: "public" | "private";
}

/** A hand-typed link can hold anything; the router also reads bare numbers as numbers. */
export function parseAppsSearch(search: Record<string, unknown>): AppsSearch {
  const text = (value: unknown) =>
    typeof value === "string" || typeof value === "number" ? String(value).trim() || undefined : undefined;
  const sort = APP_SORTS.find((s) => s === search.sort);
  const show = search.show === "public" || search.show === "private" ? search.show : undefined;
  return { q: text(search.q), owner: text(search.owner), sort: sort === "new" ? undefined : sort, show };
}
