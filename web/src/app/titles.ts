/** The browser tab title for each page, so tabs, history and bookmarks can be told apart. */
import { formatCount } from "@/chain/units";

const SITE = "Flux Explorer";

const SECTIONS: Record<string, string> = {
  blocks: "Blocks",
  nodes: "FluxNodes",
  cloud: "Flux Cloud",
  apps: "Apps",
  constellation: "Constellation",
  "rich-list": "Rich list",
  observatory: "Observatory",
  supply: "Supply",
};

/** A long id, cut in the middle. */
const short = (id: string) => (id.length > 18 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id);

/** A link typed or cut badly can hold an incomplete escape, which must not stop the page. */
const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export function titleFor(pathname: string): string {
  const [section = "", id] = pathname.split("/").filter(Boolean).map(decode);
  if (!section) return SITE;
  let title: string | undefined = SECTIONS[section];
  if (section === "block" && id) title = /^\d+$/.test(id) ? `Block ${formatCount(Number(id))}` : `Block ${short(id)}`;
  if (section === "tx" && id) title = `Transaction ${short(id)}`;
  if (section === "address" && id) title = `Address ${short(id)}`;
  if (section === "node" && id) title = `FluxNode ${short(id)}`;
  if (section === "constellation" && id) title = `Constellation of ${short(id)}`;
  if (section === "apps" && id) title = `${id} app`;
  return title ? `${title} · ${SITE}` : SITE;
}
