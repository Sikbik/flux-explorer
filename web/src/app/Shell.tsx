import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  Blocks,
  Boxes,
  ChartNoAxesCombined,
  CircleDollarSign,
  Cloud,
  Ellipsis,
  Network,
  Orbit,
  Search,
  Settings2,
} from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BLOCK_SECONDS } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import { askNode, nodeBehind } from "@/data";
import { useReducedMotion } from "@/lib/hooks";
import { SEARCH_SHORTCUT } from "@/lib/platform";
import { type MotionSetting, useSettings } from "@/lib/settings";
import { useNow } from "@/lib/time";
import { cx, Kbd, RollingNumber, Segmented } from "@/ui/primitives";
import { useLive } from "./live";
import { useStatus } from "./queries";
import { SearchPalette } from "./Search";
import s from "./shell.module.css";
import { SOURCES, switchSource, useSource } from "./source";
import { titleFor } from "./titles";

const NAV = [
  { to: "/", label: "Pulse", icon: Activity },
  { to: "/blocks", label: "Blocks", icon: Blocks },
  { to: "/nodes", label: "FluxNodes", icon: Network },
  { to: "/cloud", label: "Cloud", icon: Cloud },
  { to: "/constellation", label: "Constellation", icon: Orbit },
  { to: "/rich-list", label: "Rich list", icon: Boxes },
  { to: "/observatory", label: "Observatory", icon: ChartNoAxesCombined },
  { to: "/supply", label: "Supply", icon: CircleDollarSign },
] as const;

function isActive(path: string, to: string): boolean {
  if (to === "/") return path === "/";
  if (to === "/blocks") return path.startsWith("/block") || path.startsWith("/tx");
  if (to === "/nodes") return path.startsWith("/node");
  if (to === "/cloud") return path.startsWith("/cloud") || path.startsWith("/apps");
  return path.startsWith(to);
}

/** How many sections a phone's bottom bar shows; the rest are under More. */
const PHONE_TABS = 4;

/** Closes what is open on Escape, or on a press outside of it. */
function useDismiss(wrap: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [wrap, open, close]);
}

function ViewMenu() {
  const source = useSource();
  const { motion: motionSetting, setMotion, globeQuality, setGlobeQuality } = useSettings();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useDismiss(wrap, open, () => setOpen(false));

  return (
    <div className={s.menuWrap} ref={wrap}>
      <button
        type="button"
        className={s.menuButton}
        aria-label="View options"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Settings2 size={16} />
      </button>
      {open && (
        <div className={s.menu} role="dialog" aria-label="View options">
          <span className={s.menuTitle}>Data source</span>
          {SOURCES.map((option) => (
            <button
              key={option.id}
              type="button"
              className={s.sourceOption}
              aria-pressed={option.id === source.id}
              onClick={() => switchSource(option.id)}
            >
              <span className={s.sourceName}>{option.name}</span>
              <span className={s.sourceText}>{option.text}</span>
            </button>
          ))}
          <span className={s.menuTitle}>Motion</span>
          <Segmented<MotionSetting>
            label="Motion"
            value={motionSetting}
            onChange={setMotion}
            options={[
              { value: "system", label: "System" },
              { value: "full", label: "Full" },
              { value: "reduced", label: "Reduced" },
            ]}
          />
          <span className={s.menuTitle}>Globe quality</span>
          <Segmented
            label="Globe quality"
            value={globeQuality}
            onChange={setGlobeQuality}
            options={[
              { value: "auto", label: "Auto" },
              { value: "low", label: "Low" },
              { value: "high", label: "High" },
            ]}
          />
        </div>
      )}
    </div>
  );
}

/** The sections along the top, with a rule that slides under the one being shown. */
function SectionNav({ path }: { path: string }) {
  const nav = useRef<HTMLElement>(null);
  const [rule, setRule] = useState<{ left: number; width: number } | null>(null);
  // It slides between sections, but does not fly in when the page first draws.
  const placed = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new path moves the rule.
  useLayoutEffect(() => {
    const element = nav.current;
    if (!element) return;
    const measure = () => {
      const active = element.querySelector<HTMLElement>("[aria-current=page]");
      setRule(active?.offsetWidth ? { left: active.offsetLeft + 12, width: active.offsetWidth - 24 } : null);
    };
    measure();
    // The links change width when the fonts arrive, and with the window.
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    for (const link of element.querySelectorAll("a")) watch.observe(link);
    return () => watch.disconnect();
  }, [path]);

  useEffect(() => {
    if (rule) placed.current = true;
  }, [rule]);

  return (
    <nav ref={nav} className={s.nav} aria-label="Sections">
      {NAV.map((item) => {
        const active = isActive(path, item.to);
        return (
          <Link
            key={item.to}
            to={item.to}
            className={cx(s.navLink, active && s.navActive)}
            aria-current={active ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
      {rule && (
        <span
          className={cx(s.navPill, placed.current && s.navSliding)}
          style={{ width: rule.width, transform: `translateX(${rule.left}px)` }}
          aria-hidden="true"
        />
      )}
    </nav>
  );
}

/** The sections along the bottom of a smaller screen. */
function TabBar({ path, onSearch }: { path: string; onSearch: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useDismiss(wrap, open, () => setOpen(false));
  // biome-ignore lint/correctness/useExhaustiveDependencies: going somewhere closes the sheet.
  useEffect(() => setOpen(false), [path]);
  const more = NAV.slice(PHONE_TABS);

  const link = (item: (typeof NAV)[number], className: string | undefined) => {
    const active = isActive(path, item.to);
    return (
      <Link
        key={item.to}
        to={item.to}
        className={cx(className, active && s.tabActive)}
        aria-current={active ? "page" : undefined}
      >
        <item.icon />
        {item.label}
      </Link>
    );
  };

  return (
    <div ref={wrap}>
      {open && (
        <nav id="more-sections" className={s.sheet} aria-label="More sections">
          {more.map((item) => link(item, s.sheetLink))}
        </nav>
      )}
      <nav className={s.tabbar} aria-label="Sections">
        {NAV.map((item, i) => link(item, cx(s.tab, i >= PHONE_TABS && s.tabWide)))}
        <button type="button" className={cx(s.tab, s.tabWide)} onClick={onSearch}>
          <Search />
          Search
        </button>
        <button
          type="button"
          className={cx(s.tab, s.tabMore, more.some((item) => isActive(path, item.to)) && s.tabActive)}
          aria-expanded={open}
          aria-controls={open ? "more-sections" : undefined}
          onClick={() => setOpen((v) => !v)}
        >
          <Ellipsis />
          More
        </button>
      </nav>
    </div>
  );
}

/** Fills over the 30 second slot after each block; turns amber while the next block is late. */
function SlotBar({ time }: { time: number }) {
  const now = useNow();
  const age = now - time;
  if (age > BLOCK_SECONDS + 8) {
    return (
      <div className={s.slot} aria-hidden="true">
        <div className={s.slotLate} style={{ height: "100%" }} />
      </div>
    );
  }
  return (
    <div className={s.slot} aria-hidden="true">
      {/* Keyed by block time, so the animation restarts with each block. */}
      <SlotFill key={time} age={age} />
    </div>
  );
}

function SlotFill({ age }: { age: number }) {
  const [delay] = useState(() => -Math.max(0, Math.min(BLOCK_SECONDS, age)));
  return (
    <div className={s.slotFill} style={{ animationDelay: `${delay}s`, ["--slot" as string]: `${BLOCK_SECONDS}s` }} />
  );
}

function NetworkPill() {
  const connection = useLive((state) => state.connection);
  const latest = useLive((state) => state.latest);
  const status = useStatus();
  const height = Math.max(latest?.block.height ?? 0, status.data?.height ?? 0);
  const source = useSource();
  return (
    <Link
      to="/block/$id"
      params={{ id: String(height) }}
      className={s.network}
      disabled={!height}
      title={`${source.label}: ${connection}`}
    >
      <span
        key={latest?.block.height ?? "idle"}
        className={cx(
          s.liveDot,
          connection === "live" && s.beat,
          connection === "polling" && s.polling,
          connection === "offline" && s.offline,
        )}
      />
      {height ? <RollingNumber value={height} /> : status.isError ? "–" : "…"}
      <span className="sr-only">latest block, connection {connection}</span>
    </Link>
  );
}

/** While the site's own node isn't ready, the public APIs stand in for it. This says so, and when that is over. */
function NodeNotice() {
  const { data: node } = useQuery({
    queryKey: ["own-node"],
    queryFn: askNode,
    initialData: nodeBehind,
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  if (!node) return null;
  return (
    <p className={s.syncing} role="status">
      <span className={s.syncMark} aria-hidden="true" />
      {node.ready ? (
        <>
          This site's own node is ready.
          <button type="button" className={s.syncAction} onClick={() => window.location.reload()}>
            Use it
          </button>
        </>
      ) : (
        <>
          This site's own node{" "}
          {node.synced
            ? "is almost ready"
            : `is still syncing: block ${formatCount(node.height)} of ${formatCount(node.headers)}`}
          . Until it is ready, everything here comes from Flux's public APIs.
        </>
      )}
    </p>
  );
}

/** A node still catching up describes the past; say so rather than pass it off as now. */
function SyncNotice() {
  const source = useSource();
  const status = useStatus().data;
  if (source.id === "public" && nodeBehind()) return <NodeNotice />;
  // Right after a restart a node doesn't know yet whether there are more blocks than it has.
  if (!status || status.synced || status.headers <= status.height) return null;
  return (
    <p className={s.syncing} role="status">
      <span className={s.syncMark} aria-hidden="true" />
      Still syncing: block {formatCount(status.height)} of {formatCount(status.headers)}. Figures describe that point in
      the chain, not now.
    </p>
  );
}

export function Shell() {
  const path = useRouterState({ select: (state) => state.location.pathname });

  useEffect(() => {
    document.title = titleFor(path);
  }, [path]);
  const source = useSource();
  const latest = useLive((state) => state.latest);
  const status = useStatus();
  const reduced = useReducedMotion();
  const [searchOpen, setSearchOpen] = useState(false);
  const time = latest?.block.time ?? status.data?.time;

  useEffect(() => {
    document.documentElement.dataset.motion = reduced ? "reduced" : "full";
  }, [reduced]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]");
      if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className={s.shell}>
      <div className="backdrop" aria-hidden="true" />
      <a className="sr-only" href="#main">
        Skip to content
      </a>
      <header className={s.header}>
        <Link to="/" className={s.brand} aria-label="Flux Explorer">
          <img src="/brand/flux-symbol.svg" alt="" />
          <span>
            <span className={s.brandName}>Flux</span> <span className={s.brandSub}>Explorer</span>
          </span>
        </Link>
        <SectionNav path={path} />
        <div className={s.tools}>
          <button type="button" className={s.searchButton} onClick={() => setSearchOpen(true)}>
            <Search size={15} aria-hidden="true" />
            <span className="sr-only">Search:</span>
            <span className={s.searchLabel}>Block, address, node or app</span>
            <Kbd>{SEARCH_SHORTCUT}</Kbd>
          </button>
          <NetworkPill />
          <ViewMenu />
        </div>
        {time ? <SlotBar time={time} /> : null}
      </header>

      <main id="main" className={s.main}>
        <SyncNotice />
        <Outlet />
      </main>

      <footer className={s.footer}>
        <span>
          {source.id === "rattle" && "Data from fluxd-rattle, which checks every block from genesis."}
          {source.id === "public" && "Live data from the public Flux APIs."}
          {source.id === "demo" && "Simulated data. Nothing on this page is real."}
        </span>
        <span>
          A community project: <a href="https://github.com/Sikbik/flux-explorer">Flux Explorer</a> and{" "}
          <a href="https://github.com/Sikbik/fluxd-rattle">fluxd-rattle</a>, open source under MIT (
          <a href="/licenses.txt">licences</a>)
        </span>
      </footer>

      <TabBar path={path} onSearch={() => setSearchOpen(true)} />

      <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
