/** FLUX on other chains that the address has claimed, or can claim, through Flux Fusion. */
import { useSource } from "@/app/source";
import { type ChainClaims, claimsByChain } from "@/fusion/claims";
import { useActiveChains, useFusion } from "@/fusion/queries";
import { Amount, cx, ErrorState, Meter, Panel, Skeleton } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import s from "./address.module.css";

const GUIDE = "https://docs.runonflux.com/fluxnodes/claim-parallel-assets/";

const NOTE: Record<ChainClaims["state"], string | null> = {
  open: null,
  retired: "shut down, paid out as FLUX",
  paused: "paused",
};

function Airdrop({ airdrop }: { airdrop: ChainClaims["airdrop"] }) {
  if (!airdrop) return <span className="muted">None</span>;
  if (airdrop.unclaimed > 0n) {
    return (
      <span className={s.claimable}>
        <Amount value={airdrop.unclaimed} decimals={2} unit={false} /> to claim
      </span>
    );
  }
  return (
    <span>
      <Amount value={airdrop.claimed} decimals={2} unit={false} /> claimed
    </span>
  );
}

export function ParallelAssets({ address, expected }: { address: string; expected: boolean }) {
  const source = useSource();
  // The simulator's addresses are made up, so Fusion knows none of them.
  const live = source.id !== "demo";
  const fusion = useFusion(address, live);
  const active = useActiveChains(live);
  const data = fusion.data;

  // Most addresses have nothing on other chains, so the section appears only once there is something to say;
  // one known to be paid block rewards says so while it loads.
  if (!live || (!data && !expected)) return null;
  if (data && data.mining.mined === 0n && data.airdrops.length === 0) return null;

  const claims = data ? claimsByChain(data.mining, data.airdrops, active.data ?? null) : null;

  return (
    <Panel title="Parallel assets" subtitle="FLUX on other chains, from Flux Fusion">
      {!data || !claims ? (
        fusion.isError ? (
          <ErrorState error={fusion.error} retry={() => fusion.refetch()} />
        ) : (
          <Skeleton height={260} />
        )
      ) : (
        <>
          <dl className={s.claimTotals}>
            <div>
              <dt>To claim</dt>
              <dd className={cx(claims.toClaim > 0n && s.claimable)}>
                <Amount value={claims.toClaim} decimals={2} minor />
              </dd>
            </div>
            <div>
              <dt>Claimed</dt>
              <dd>
                <Amount value={claims.claimed} decimals={2} minor />
              </dd>
            </div>
            {data.mining.mined > 0n && (
              <div>
                <dt>Each chain's share</dt>
                <dd>
                  <Amount value={data.mining.perChain} decimals={2} minor />
                </dd>
                <dd className={s.claimHint}>
                  A tenth of <Amount value={data.mining.mined} decimals={0} /> in block rewards since block 825,000
                </dd>
              </div>
            )}
          </dl>

          <div className={table.scroll}>
            <table className={cx(table.table, s.claims)}>
              <thead>
                <tr>
                  <th scope="col">Chain</th>
                  <th scope="col" className={table.right}>
                    To claim
                  </th>
                  <th scope="col" className={table.right}>
                    Claimed
                  </th>
                  <th scope="col" className={table.hideSm}>
                    Share claimed
                  </th>
                  <th scope="col" className={table.hideSm}>
                    Airdrop
                  </th>
                  <th scope="col" className={cx(table.right, table.hideSm)}>
                    Fees paid
                  </th>
                </tr>
              </thead>
              <tbody>
                {claims.chains.map((c) => (
                  <tr key={c.chain}>
                    <th scope="row">
                      {c.name}
                      {NOTE[c.state] && <span className={s.chainNote}>{NOTE[c.state]}</span>}
                    </th>
                    <td className={cx(table.right, c.toClaim > 0n && s.claimable)}>
                      <Amount value={c.toClaim} decimals={2} unit={false} />
                    </td>
                    <td className={table.right}>
                      <Amount value={c.claimed} decimals={2} unit={false} />
                    </td>
                    <td className={cx(table.hideSm, s.shareCell)}>
                      {c.mining && data.mining.perChain > 0n ? (
                        <Meter
                          fraction={Number(c.mining.claimed) / Number(data.mining.perChain)}
                          label={`${c.name}: share of block rewards claimed`}
                        />
                      ) : (
                        <span className="muted">None</span>
                      )}
                    </td>
                    <td className={table.hideSm}>
                      <Airdrop airdrop={c.airdrop} />
                    </td>
                    <td className={cx(table.right, table.hideSm)}>
                      <Amount value={c.fees} decimals={2} unit={false} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className={s.claimNote}>
            Claims are made in Zelcore, in the Fusion app, and each pays its chain's fee.{" "}
            <a href={GUIDE} target="_blank" rel="noopener noreferrer">
              How to claim
            </a>
            {data.mining.isMiner && ". Fusion whitelists mining pools before they can claim their share"}
          </p>
        </>
      )}
    </Panel>
  );
}
