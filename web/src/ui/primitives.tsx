import { AlertTriangle, Check, Copy, DatabaseZap, SearchX } from "lucide-react";
import { type CSSProperties, createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatFlux, formatPercent, zat } from "@/chain/units";
import { SourceError, type Tier, type TxKind } from "@/data/contract";
import { describeTime, formatAge, formatDate, formatDateTime, useNow } from "@/lib/time";
import s from "./ui.module.css";

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/** Given by a section that can be put away, so that its heading offers to. */
export const FoldContext = createContext<{ title: string; fold: () => void } | null>(null);

export function Panel({
  title,
  subtitle,
  actions,
  children,
  live,
  flush,
  className,
  style,
  "aria-label": ariaLabel,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  live?: boolean;
  /** no inner padding, for tables */
  flush?: boolean;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
}) {
  const fold = useContext(FoldContext);
  return (
    <section className={cx(s.panel, live && s.live, className)} style={style} aria-label={ariaLabel}>
      <div className={s.panelInner}>
        {(title || actions || fold) && (
          <header className={s.panelHead}>
            <div className={s.panelRow}>
              {title && <h2 className={s.panelTitle}>{title}</h2>}
              <span className={s.panelRule} aria-hidden="true" />
              {(actions || fold) && (
                <div className={s.panelActions}>
                  {actions}
                  {fold && (
                    <button
                      type="button"
                      className={cx(s.button, s.small, s.fold)}
                      aria-label={`Hide ${fold.title}`}
                      onClick={fold.fold}
                    >
                      Hide
                    </button>
                  )}
                </div>
              )}
            </div>
            {subtitle && <p className={s.panelSub}>{subtitle}</p>}
          </header>
        )}
        <div className={flush ? s.flush : s.panelBody}>
          {/* Only the section itself is put away, not a panel inside it. */}
          {fold ? <FoldContext.Provider value={null}>{children}</FoldContext.Provider> : children}
        </div>
      </div>
    </section>
  );
}

export function Stat({
  label,
  value,
  hint,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx(s.stat, className)}>
      <span className={s.statLabel}>{label}</span>
      <span className={s.statValue}>{value}</span>
      {hint && <span className={s.statHint}>{hint}</span>}
    </div>
  );
}

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/** Digits roll to their new value, so a new block height visibly ticks over. */
export function RollingNumber({ value }: { value: number }) {
  const text = formatCount(value);
  return (
    <span>
      <span className="sr-only">{text}</span>
      <span className={s.roll} aria-hidden="true">
        {[...text].map((char, i) => {
          // Keyed from the right, so digits keep their column when the number grows.
          const key = text.length - i;
          return /\d/.test(char) ? (
            <span key={key} className={s.digit}>
              <span className={s.strip} style={{ transform: `translateY(${-Number(char)}em)` }}>
                {DIGITS.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          ) : (
            <span key={key}>{char}</span>
          );
        })}
      </span>
    </span>
  );
}

/** A small flat-topped hexagon, the shape of the network in this explorer. */
export function HexMark({ color, size = 10, filled = true }: { color: string; size?: number; filled?: boolean }) {
  return (
    <svg className={s.hexMark} width={size} height={size} viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M2.6 0.9h4.8L9.8 5 7.4 9.1H2.6L0.2 5z"
        fill={filled ? color : "none"}
        stroke={color}
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export const tierColor = (tier: Tier | null | undefined) => (tier ? `var(--tier-${tier})` : "var(--tier-unknown)");

export function TierBadge({ tier, className }: { tier: Tier | null | undefined; className?: string }) {
  return (
    <span className={cx(s.tier, className)}>
      <HexMark color={tierColor(tier)} />
      <span data-tier-name="">{tier ? TIER_INFO[tier].name : "Unknown tier"}</span>
    </span>
  );
}

export const KIND_LABEL: Record<TxKind, string> = {
  coinbase: "Block reward",
  transfer: "Transfer",
  app: "App payment",
  confirm: "Confirmation",
  start: "Node start",
  shielded: "Shielded",
};

/** Fixed categorical slots (validated order). Coinbase is always exactly one per block. */
export const KIND_COLOR: Record<TxKind, string> = {
  transfer: "var(--viz-1)",
  app: "var(--viz-2)",
  confirm: "var(--viz-3)",
  start: "var(--viz-4)",
  shielded: "var(--viz-5)",
  coinbase: "var(--viz-other)",
};

/** A kind of transaction with its colour; `children` say something other than its name. */
export function KindChip({ kind, children }: { kind: TxKind; children?: ReactNode }) {
  return (
    <span className={s.chip}>
      <span className={s.dot} style={{ background: KIND_COLOR[kind] }} />
      {children ?? KIND_LABEL[kind]}
    </span>
  );
}

export type Tone = "ok" | "warn" | "crit" | "info" | "neutral";

export function Badge({ tone = "neutral", icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={cx(s.badge, s[tone])}>
      {icon}
      {children}
    </span>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={cx(s.copy, copied && s.copied)}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1400);
        });
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

export function shorten(value: string, lead = 8, tail = 6): string {
  return value.length <= lead + tail + 1 ? value : `${value.slice(0, lead)}…${value.slice(-tail)}`;
}

/** A long identifier, shortened in the middle, with the full value on hover and a copy button. */
export function Hash({
  value,
  lead,
  tail,
  keep,
  tight,
  copy = true,
  children,
}: {
  value: string;
  lead?: number;
  tail?: number;
  /**
   * Show the whole value, cut in the middle only as far as the width demands, always keeping
   * this many characters at the end. For headline identifiers, where there is usually room.
   */
  keep?: number;
  /** a shorter form, as lead and tail, which a narrow table shows instead */
  tight?: [number, number];
  copy?: boolean;
  /** replaces the text, e.g. with a link; receives the shortened form */
  children?: (short: ReactNode) => ReactNode;
}) {
  if (keep !== undefined) {
    return (
      <span className={cx(s.hash, s.fluid)}>
        <span className={cx("mono", s.middle)} title={value}>
          <span className={s.hashText}>{value.slice(0, -keep)}</span>
          <span>{value.slice(-keep)}</span>
        </span>
        {copy && <CopyButton value={value} />}
      </span>
    );
  }
  const short = tight ? (
    <>
      <span data-roomy="">{shorten(value, lead, tail)}</span>
      <span data-tight="">{shorten(value, ...tight)}</span>
    </>
  ) : (
    shorten(value, lead, tail)
  );
  return (
    <span className={s.hash}>
      <span className={cx("mono", s.hashText)} title={value}>
        {children ? children(short) : short}
      </span>
      {copy && <CopyButton value={value} />}
    </span>
  );
}

export function Amount({
  value,
  sign,
  compact,
  exact,
  decimals,
  minor,
  unit = true,
  tone,
  className,
}: {
  value: string | bigint;
  sign?: boolean;
  compact?: boolean;
  /** every significant decimal, where figures must add up */
  exact?: boolean;
  /** most decimals to show, for estimates */
  decimals?: number;
  /** small decimals, for headline figures */
  minor?: boolean;
  unit?: boolean;
  /** colour by sign, for balance changes */
  tone?: boolean;
  className?: string;
}) {
  const text = formatFlux(value, { sign, compact, decimals: exact ? 8 : decimals });
  const [whole, fraction] = /^[^.]*\.\d+$/.test(text) ? text.split(".") : [text, undefined];
  const v = zat(value);
  return (
    <span
      className={cx(s.amount, minor && s.minor, tone && v > 0n && s.positive, tone && v < 0n && s.negative, className)}
      title={`${formatFlux(value, { decimals: 8 })} FLUX`}
      // How long the figure is, so a headline can size it to the room it has.
      data-figure=""
      // Small decimals take under half the room of full-size digits.
      style={
        {
          "--chars": whole!.length + (fraction ? (fraction.length + 1) * (minor ? 0.45 : 1) : 0) + (unit ? 3 : 0),
        } as CSSProperties
      }
    >
      {whole}
      {fraction !== undefined && <span className={s.fraction}>.{fraction}</span>}
      {unit && <span className={s.unit}>FLUX</span>}
    </span>
  );
}

/** By how much something rose or fell, told by an arrow and a word rather than a colour. */
export function Change({ by }: { by: number }) {
  return (
    <>
      <span aria-hidden="true">{by < 0 ? "▼" : "▲"}</span>
      <span className="sr-only">{by < 0 ? "down" : "up"}</span> {formatPercent(Math.abs(by))}
    </>
  );
}

export function TimeAgo({ time, className }: { time: number; className?: string }) {
  const now = useNow();
  return (
    <time className={className} dateTime={new Date(time * 1000).toISOString()} title={describeTime(time)}>
      {formatAge(now - time)}
    </time>
  );
}

/** A moment in the visitor's time, to the second or only as a `date`. UTC shows on hover. */
export function Moment({ time, date, className }: { time: number; date?: boolean; className?: string }) {
  return (
    <time className={className} dateTime={new Date(time * 1000).toISOString()} title={describeTime(time)}>
      {date ? formatDate(time) : formatDateTime(time)}
    </time>
  );
}

export function Button({
  children,
  variant,
  small,
  icon,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary";
  small?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(s.button, variant === "primary" && s.primary, small && s.small, rest.className)}
    >
      {icon}
      {children}
    </button>
  );
}

/** Styles a link as a button. */
export const buttonClass = (small?: boolean, primary?: boolean) => cx(s.button, primary && s.primary, small && s.small);

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  caption,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  /** A word shown before the options, where they would not say on their own what they choose. */
  caption?: string;
}) {
  return (
    <fieldset className={s.segmented}>
      <legend className="sr-only">{label}</legend>
      {caption && (
        <span className={s.segmentCaption} aria-hidden="true">
          {caption}
        </span>
      )}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className={s.segment}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

export function Skeleton({
  width = "100%",
  height = 16,
  style,
}: {
  width?: number | string;
  height?: number | string;
  style?: CSSProperties;
}) {
  return <span className={s.skeleton} style={{ width, height, ...style }} aria-hidden="true" />;
}

export function EmptyState({
  title,
  children,
  icon,
  action,
  heading,
}: {
  title: string;
  children?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  /** The title is the heading of the page, which has no other. */
  heading?: boolean;
}) {
  const Title = heading ? "h1" : "p";
  return (
    <div className={s.state}>
      {icon ?? <SearchX className={s.stateIcon} strokeWidth={1.25} />}
      <Title className={s.stateTitle}>{title}</Title>
      {children && <p className={s.stateText}>{children}</p>}
      {action}
    </div>
  );
}

/** What the app offers when the current data source cannot answer at all, such as another source. */
export const UnsupportedAction = createContext<ReactNode>(null);

/** True for a question the data source can never answer, such as history without the explorer index. */
export const isUnsupported = (error: unknown) => error instanceof SourceError && error.kind === "unsupported";

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const elsewhere = useContext(UnsupportedAction);
  const message = error instanceof Error ? error.message : String(error);
  if (isUnsupported(error)) {
    return (
      <EmptyState
        title="Needs the explorer index"
        icon={<DatabaseZap className={s.stateIcon} strokeWidth={1.25} />}
        action={elsewhere}
      >
        {message}
      </EmptyState>
    );
  }
  return (
    <div className={s.state} role="alert">
      <AlertTriangle className={s.stateIcon} strokeWidth={1.25} />
      <p className={s.stateTitle}>Could not load this</p>
      <p className={s.stateText}>{message}</p>
      {retry && (
        <Button small onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className={s.kbd}>{children}</kbd>;
}

export function Meter({ fraction, color, label }: { fraction: number; color?: string; label: string }) {
  const percent = Math.max(0, Math.min(100, fraction * 100));
  return (
    // biome-ignore lint/a11y/useSemanticElements: <meter> cannot be styled consistently across browsers.
    <div
      className={s.meter}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      style={color ? ({ "--meter": color } as CSSProperties) : undefined}
    >
      <div className={s.meterFill} style={{ width: `${percent}%` }} />
    </div>
  );
}
