/** The last few dozen blocks: what they carried, how punctual they were, how much they moved. */
import { useNavigate } from "@tanstack/react-router";
import { useRecentBlocks } from "@/app/queries";
import { BLOCK_SECONDS } from "@/chain/protocol";
import { fluxNumber, formatCompact } from "@/chain/units";
import { formatClock } from "@/lib/time";
import { KIND_COLOR, KIND_LABEL, Panel, Skeleton } from "@/ui/primitives";
import { COMPOSITION_KINDS } from "@/viz/bars";
import { type ColumnDatum, ColumnsChart } from "@/viz/ColumnsChart";
import s from "./pulse.module.css";

export function Activity() {
  const blocks = useRecentBlocks();
  const navigate = useNavigate();
  const items = blocks.data ? [...blocks.data.items].reverse() : [];
  const tick = (i: number) => (i % 13 === 0 && items[i] ? formatClock(items[i].time).slice(0, 5) : undefined);
  const open = (key: string) => void navigate({ to: "/block/$id", params: { id: key } });

  const kinds: ColumnDatum[] = items.map((b, i) => ({
    key: String(b.height),
    title: `Block ${b.height.toLocaleString("en-US")}`,
    tick: tick(i),
    values: COMPOSITION_KINDS.map((k) => b.kinds[k]),
  }));

  // Only between neighbouring blocks: across a hole the time would look like a very late block.
  const gaps: ColumnDatum[] = items.slice(1).flatMap((b, i) => {
    if (b.height !== items[i]!.height + 1) return [];
    const gap = Math.max(0, b.time - items[i]!.time);
    return {
      key: String(b.height),
      title: `Block ${b.height.toLocaleString("en-US")}`,
      tick: tick(i + 1),
      values: [gap],
      color: gap > BLOCK_SECONDS * 1.5 ? "var(--status-warn)" : undefined,
    };
  });

  const moved: ColumnDatum[] = items.map((b, i) => ({
    key: String(b.height),
    title: `Block ${b.height.toLocaleString("en-US")}`,
    tick: tick(i),
    values: [fluxNumber(b.transferred)],
  }));

  const late = gaps.filter((g) => g.color).length;

  // The list of blocks above says why; empty charts would claim every slot was filled.
  if (blocks.isError && !blocks.data) return null;

  if (blocks.isPending) {
    return (
      <div className={s.grid3}>
        <Skeleton height={230} />
        <Skeleton height={230} />
        <Skeleton height={230} />
      </div>
    );
  }

  return (
    <div className={s.grid3}>
      <Panel title="Transactions per block" subtitle="Mostly FluxNodes proving they are alive">
        <ColumnsChart
          label="Transactions per block by kind, latest blocks"
          data={kinds}
          series={COMPOSITION_KINDS.map((k) => ({ name: KIND_LABEL[k], color: KIND_COLOR[k] }))}
          onSelect={open}
        />
      </Panel>
      <Panel
        title="Seconds between blocks"
        subtitle={late === 0 ? "Every slot filled" : `${late} late ${late === 1 ? "block" : "blocks"} in view`}
      >
        <ColumnsChart
          label="Seconds between consecutive blocks"
          data={gaps}
          series={[{ name: "seconds", color: "var(--viz-1)" }]}
          format={(v) => `${Math.round(v)} s`}
          reference={{ value: BLOCK_SECONDS, label: "30 s slot" }}
          onSelect={open}
        />
      </Panel>
      <Panel title="FLUX moved per block" subtitle="Transparent outputs, change included">
        <ColumnsChart
          label="FLUX moved per block"
          data={moved}
          series={[{ name: "FLUX", color: "var(--viz-1)" }]}
          format={(v) => formatCompact(v)}
          onSelect={open}
        />
      </Panel>
    </div>
  );
}
