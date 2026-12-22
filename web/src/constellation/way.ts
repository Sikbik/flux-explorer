/** How far, and which way, a map follows the money. Small on purpose: the router reads it too. */

/** Back to where it came from, on to where it went, or both. */
export type Way = "both" | "sources" | "destinations";

export const MOST_HOPS = 4;
