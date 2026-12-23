import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AppWindow,
  ArrowRight,
  Blocks,
  CircleHelp,
  CornerDownRight,
  Hash as HashIcon,
  MapPin,
  Network,
  Search,
  Server,
  Wallet,
} from "lucide-react";
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import type { NodesSearch } from "@/features/nodes/search";
import { matchApps } from "@/fluxos/apps";
import { useApps } from "@/fluxos/queries";
import { addressLabel } from "@/lib/labels";
import { classify, type Query } from "@/lib/search";
import { KNOWN, PAGES, type Page, type Suggestion, suggest } from "@/lib/suggest";
import { HexMark, isUnsupported, Kbd, shorten, tierColor } from "@/ui/primitives";
import { hostOf, useLocations } from "./locations";
import { usePriceSite } from "./prices";
import { useRegistry, useStatus } from "./queries";
import s from "./search.module.css";
import { useSource } from "./source";

interface Option {
  key: string;
  icon: ReactNode;
  title: ReactNode;
  hint: ReactNode;
  go?: () => void;
}

const RECENT_KEY = "flux-explorer:recent-searches";

function readRecent(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}

function remember(value: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([value, ...readRecent().filter((v) => v !== value)].slice(0, 6)));
  } catch {
    // private mode: nothing to remember
  }
}

/** A 64 character hash may name a block or a transaction: ask for both, take what exists. */
function useHashKind(query: Query) {
  const source = useSource();
  const hash = query.type === "hash" ? query.hash : "";
  return useQuery({
    queryKey: [source.id, "resolve", hash],
    enabled: hash !== "",
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const [block, tx] = await Promise.allSettled([source.block(hash, signal), source.tx(hash, signal)]);
      // Without its explorer index a node cannot look transactions up; the page will say so.
      const blind = tx.status === "rejected" && isUnsupported(tx.reason) && block.status === "rejected";
      return { block: block.status === "fulfilled", tx: tx.status === "fulfilled" || blind };
    },
  });
}

export function SearchPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className={s.dialog}
      aria-label="Search the chain"
      onClose={onClose}
      onClick={(event) => event.target === dialog.current && onClose()}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      {open && <PaletteBody onClose={onClose} />}
    </dialog>
  );
}

function PaletteBody({ onClose }: { onClose: () => void }) {
  const [input, setInput] = useState("");
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const status = useStatus();
  const deferred = useDeferredValue(input);
  const query = useMemo(() => classify(deferred), [deferred]);
  const hashKind = useHashKind(query);
  const registry = useRegistry();
  // The app list and the node places are large, so they are only read once someone types a word.
  const word = query.type === "text" && query.text.length >= 3;
  const real = useSource().id !== "demo";
  const apps = useApps(word && real);
  const locations = useLocations(word);
  const priceSite = usePriceSite();

  const finish = (value: string, go: () => void) => () => {
    remember(value);
    onClose();
    go();
  };

  const options: Option[] = (() => {
    const block = (id: string | number, title: ReactNode, hint: ReactNode): Option => ({
      key: `block-${id}`,
      icon: <Blocks />,
      title,
      hint,
      go: finish(input, () => navigate({ to: "/block/$id", params: { id: String(id) } })),
    });
    const tx = (txid: string, hint: ReactNode): Option => ({
      key: `tx-${txid}`,
      icon: <HashIcon />,
      title: (
        <>
          Transaction <span className="mono">{shorten(txid, 12, 8)}</span>
        </>
      ),
      hint,
      go: finish(input, () => navigate({ to: "/tx/$txid", params: { txid } })),
    });
    const address = (value: string, title: ReactNode, hint: ReactNode): Option => ({
      key: `address-${value}`,
      icon: <Wallet />,
      title,
      hint,
      go: finish(input, () => navigate({ to: "/address/$address", params: { address: value } })),
    });
    const page = (found: Page): Option => ({
      key: `page-${found.label}`,
      icon: <CornerDownRight />,
      title: found.label,
      hint: "Page",
      go: finish(input, () => navigate({ to: found.to, hash: "hash" in found ? found.hash : undefined })),
    });
    // The FluxNode list, shown filtered.
    const list = (key: string, icon: ReactNode, title: ReactNode, count: number, search: NodesSearch): Option => ({
      key,
      icon,
      title,
      hint: `${formatCount(count)} ${count === 1 ? "node" : "nodes"}`,
      go: finish(input, () => navigate({ to: "/nodes", search, hash: "registry" })),
    });
    const suggested = (found: Suggestion): Option => {
      switch (found.type) {
        case "page":
          return page(found.page);
        case "known":
          return address(found.address, found.label, <span className="mono">{shorten(found.address, 10, 8)}</span>);
        case "tier":
          return list(
            `tier-${found.tier}`,
            <HexMark color={tierColor(found.tier)} size={16} />,
            `${TIER_INFO[found.tier].name} FluxNodes`,
            found.count,
            { tier: found.tier },
          );
        case "country":
          return list(`country-${found.country}`, <MapPin />, `FluxNodes in ${found.country}`, found.count, {
            q: found.country,
          });
        case "host":
          return list(`host-${found.org}`, <Server />, `FluxNodes at ${found.org}`, found.count, { q: found.org });
        case "payee":
          return address(
            found.address,
            <span className="mono">{shorten(found.address, 14, 10)}</span>,
            `Address paid by ${formatCount(found.count)} ${found.count === 1 ? "FluxNode" : "FluxNodes"}`,
          );
      }
    };
    const node = (collateral: string, title: ReactNode, hint: ReactNode, icon: ReactNode = <Network />): Option => ({
      key: `node-${collateral}`,
      icon,
      title,
      hint,
      go: finish(input, () => navigate({ to: "/node/$collateral", params: { collateral } })),
    });

    switch (query.type) {
      case "empty": {
        const recent = readRecent().map((value) => ({
          key: `recent-${value}`,
          icon: <Search />,
          title: <span className="mono">{shorten(value, 16, 10)}</span>,
          hint: "Recent",
          go: () => {
            setInput(value);
            setActive(0);
          },
        }));
        // Somewhere to go without typing: the newest block, the busiest pages and the addresses known by name.
        const tip = status.data?.height;
        return [
          ...recent,
          ...(tip ? [block(tip, `Latest block, ${formatCount(tip)}`, "Go to block")] : []),
          ...PAGES.filter((p) => p.to === "/nodes" || p.to === "/rich-list").map(page),
          ...KNOWN.slice(0, 2).map((known) => address(known, addressLabel(known) ?? known, "Known address")),
        ];
      }
      case "height": {
        const tip = status.data?.height;
        if (tip !== undefined && query.height > tip) {
          return [
            {
              key: "future",
              icon: <CircleHelp />,
              title: `Block ${formatCount(query.height)} does not exist yet`,
              hint: `The tip is ${formatCount(tip)}.`,
            },
          ];
        }
        return [block(query.height, `Block ${formatCount(query.height)}`, "Go to block")];
      }
      case "hash": {
        const found = hashKind.data;
        const asBlock = block(
          query.hash,
          <>
            Block <span className="mono">{shorten(query.hash, 12, 8)}</span>
          </>,
          "Block hash",
        );
        const asTx = tx(query.hash, "Transaction ID");
        if (!found) return [asBlock, asTx];
        if (found.block && !found.tx) return [asBlock];
        if (found.tx && !found.block) return [asTx];
        if (!found.block && !found.tx) {
          return [
            {
              key: "missing",
              icon: <CircleHelp />,
              title: "No block or transaction has this hash",
              hint: "Check it was copied in full.",
            },
          ];
        }
        return [asBlock, asTx];
      }
      case "address":
        return [
          address(
            query.address,
            <span className="mono">{query.address}</span>,
            addressLabel(query.address) ?? "Address",
          ),
        ];
      case "shielded":
        return [
          {
            key: "shielded",
            icon: <CircleHelp />,
            title: "Shielded addresses are private",
            hint: "Their balances and history are not visible on chain, so there is nothing to show.",
          },
        ];
      case "outpoint": {
        const collateral = `${query.txid}:${query.vout}`;
        return [
          node(
            collateral,
            <>
              FluxNode <span className="mono">{shorten(collateral, 12, 6)}</span>
            </>,
            "Collateral",
          ),
        ];
      }
      case "ip": {
        const host = query.ip.split(":")[0]!;
        const matches = (registry.data?.nodes ?? [])
          .filter((n) => (query.ip.includes(":") ? n.ip === query.ip : n.ip.split(":")[0] === host))
          .slice(0, 8);
        if (!registry.data)
          return [{ key: "loading", icon: <Network />, title: "Looking through the node list…", hint: "" }];
        if (matches.length === 0) {
          return [{ key: "none", icon: <CircleHelp />, title: `No FluxNode at ${query.ip}`, hint: "" }];
        }
        return matches.map((n) =>
          node(
            n.collateral,
            <span className="mono">{n.ip}</span>,
            `${n.tier[0]!.toUpperCase()}${n.tier.slice(1)} node`,
            <HexMark color={tierColor(n.tier)} size={16} />,
          ),
        );
      }
      case "text": {
        const needle = query.text.toLowerCase();
        const nodes = registry.data?.nodes ?? [];
        const found = suggest(query.text, nodes, (n) => locations.data?.get(hostOf(n.ip)))
          // Without a price service there is no price to go to.
          .filter((s) => priceSite !== null || s.type !== "page" || !("hash" in s.page))
          .map(suggested);
        const matches = (needle.length >= 6 ? nodes.filter((n) => n.collateral.startsWith(needle)) : [])
          .slice(0, 4)
          .map((n) =>
            node(
              n.collateral,
              <span className="mono">{shorten(n.collateral, 14, 8)}</span>,
              n.address ? `${n.ip}, paid to ${shorten(n.address)}` : n.ip,
            ),
          );
        const named = matchApps(apps.data ?? [], needle, 6).map(
          (app): Option => ({
            key: `app-${app.name}`,
            icon: <AppWindow />,
            title: app.name,
            hint: app.instances === 1 ? "App, 1 copy" : `App, ${formatCount(app.instances)} copies`,
            go: finish(input, () => navigate({ to: "/apps/$name", params: { name: app.name } })),
          }),
        );
        const all = [...found, ...matches, ...named];
        if (all.length > 0) return all;
        if (apps.isFetching || locations.isFetching)
          return [{ key: "apps", icon: <AppWindow />, title: "Looking through the apps and nodes…", hint: "" }];
        return [
          {
            key: "nothing",
            icon: <CircleHelp />,
            title: "Nothing matches yet",
            hint: "Try a block, a hash, an address, a node, an IP, an app, a tier or a country.",
          },
        ];
      }
    }
  })();

  const selected = Math.min(active, Math.max(0, options.length - 1));

  return (
    <div className={s.body}>
      <div className={s.inputRow}>
        <Search size={18} />
        <input
          // biome-ignore lint/a11y/noAutofocus: the palette exists to be typed into
          autoFocus
          className={s.input}
          value={input}
          placeholder="Block, transaction, address, node, app or country"
          aria-label="Search"
          aria-controls="search-results"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setInput(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((selected + 1) % Math.max(1, options.length));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((selected - 1 + options.length) % Math.max(1, options.length));
            } else if (event.key === "Enter") {
              event.preventDefault();
              options[selected]?.go?.();
            }
          }}
        />
        <Kbd>esc</Kbd>
      </div>
      <div id="search-results" className={s.results} role="listbox" aria-label="Results">
        {options.map((option, i) => (
          <button
            key={option.key}
            type="button"
            role="option"
            aria-selected={i === selected}
            className={s.option}
            disabled={!option.go}
            onPointerMove={() => setActive(i)}
            onClick={option.go}
          >
            <span className={s.icon}>{option.icon}</span>
            <span className={s.text}>
              <span className={s.title}>{option.title}</span>
              <span className={s.hint}>{option.hint}</span>
            </span>
            {option.go && <ArrowRight className={s.arrow} size={15} />}
          </button>
        ))}
      </div>
    </div>
  );
}
