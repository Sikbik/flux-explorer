/**
 * FLUX on other chains that the address has claimed, or can claim, through Flux Fusion, and what the addresses
 * it was paid to hold there now.
 */
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useSource } from "@/app/source";
import type { ClaimRecord, MiningSummary, SnapshotClaim } from "@/fusion/api";
import { READERS } from "@/fusion/balances";
import { chainOf } from "@/fusion/chains";
import { type ChainClaims, type Claims, claimsByChain } from "@/fusion/claims";
import { useActiveChains, useBalances, useFusion } from "@/fusion/queries";
import { formatDate } from "@/lib/time";
import { useExpand } from "@/ui/Expand";
import { Fold } from "@/ui/Fold";
import { Amount, cx, ErrorState, Meter, Panel, Skeleton, shorten } from "@/ui/primitives";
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

/** A claim paid as FLUX: to this address itself, or to another Flux address. */
function AsFlux({ to, own }: { to: string; own: string }) {
  if (to === own) return <span title="Paid as FLUX to this address">As FLUX, here</span>;
  return (
    <>
      As FLUX to{" "}
      <Link to="/address/$address" params={{ address: to }} className="mono">
        {shorten(to, 6, 4)}
      </Link>
    </>
  );
}

/** An address or transaction on another chain, linked to that chain's explorer where there is one. */
function Elsewhere({ value, href }: { value: string; href: string | null }) {
  const short = shorten(value, 8, 6);
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="mono" title={value}>
      {short}
    </a>
  ) : (
    <span className="mono" title={value}>
      {short}
    </span>
  );
}

/** A chain can have been paid at more than one address; only this many are asked about. */
const MOST_ADDRESSES = 3;

const total = (balances: readonly UseQueryResult<bigint>[]) => balances.reduce((sum, b) => sum + (b.data ?? 0n), 0n);

/** What the addresses a chain's claims were paid to hold there now. */
function Held({ balances }: { balances: readonly UseQueryResult<bigint>[] }) {
  if (balances.length === 0) {
    return (
      <span className="muted" title="No claim paid there, or the chain is not read">
        –
      </span>
    );
  }
  const failed = balances.find((b) => b.isError);
  if (failed) {
    return (
      <span className="muted" title={(failed.error as Error).message}>
        Unread
      </span>
    );
  }
  if (balances.some((b) => b.isPending)) return <span className="muted">…</span>;
  return <Amount value={total(balances)} decimals={2} unit={false} />;
}

/** How many claims to list before asking. */
const FEW = 8;

interface Paid {
  key: string;
  chain: string;
  kind: "Block rewards" | "Airdrop";
  amount: bigint;
  fee: bigint;
  /** null for airdrops, which Fusion does not date */
  time: number | null;
  to: string;
  txid: string;
  asFlux: boolean;
}

/** Every claim paid out: the mining claims newest first, then the airdrops, which came before them. */
function paidOut(records: readonly ClaimRecord[], airdrops: readonly SnapshotClaim[]): Paid[] {
  return [
    ...records.map((r): Paid => ({ ...r, key: `${r.chain}:${r.txid}`, kind: "Block rewards" })),
    ...airdrops
      .filter((a) => a.claimed)
      .map((a): Paid => ({ ...a, key: `${a.chain}:${a.txid}:airdrop`, kind: "Airdrop", time: null })),
  ];
}

/** True when some of these went somewhere other than as FLUX to the address itself. */
const elsewhere = (paid: readonly { address: string; asFlux: boolean }[], own: string) =>
  paid.some((p) => p.address && !(p.asFlux && p.address === own));

function History({ claims, own }: { claims: Paid[]; own: string }) {
  const list = useExpand(claims.length, FEW);
  // A column that would say the same in every row is left out.
  const destinations = elsewhere(
    claims.map((c) => ({ address: c.to, asFlux: c.asFlux })),
    own,
  );
  const shown = claims.slice(0, list.shown);
  if (claims.length === 0) return null;
  return (
    <>
      <h3 className={s.claimHistory}>Claims paid out</h3>
      {/* On a wide screen all of them scroll in their own box, so what follows stays close. */}
      <div
        ref={list.anchor}
        className={cx(table.scroll, s.historyScroll, list.boxed && s.claimScroll)}
        {...(list.boxed && { role: "region", "aria-label": "Claims paid out", tabIndex: 0 })}
      >
        <table className={cx(table.table, s.compact)}>
          <thead>
            <tr>
              <th scope="col" className={table.hideSm}>
                Date
              </th>
              <th scope="col">Chain</th>
              <th scope="col" className={table.hideSm}>
                Kind
              </th>
              <th scope="col" className={table.right}>
                Amount
              </th>
              <th scope="col" className={cx(table.right, table.hideSm, s.colFee)}>
                Fee
              </th>
              {destinations && (
                <th scope="col" className={table.hideSm}>
                  Paid to
                </th>
              )}
              <th scope="col">Transaction</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => {
              const chain = chainOf(c.chain);
              return (
                <tr key={c.key}>
                  <td className={table.hideSm}>
                    {c.time ? formatDate(c.time) : <span className="muted">Undated</span>}
                  </td>
                  <td>
                    {chain.name}
                    <span className={s.underChain}>{c.time ? formatDate(c.time) : "Undated"}</span>
                  </td>
                  <td className={table.hideSm}>{c.kind}</td>
                  <td className={table.right}>
                    <Amount value={c.amount} decimals={2} unit={false} />
                  </td>
                  <td className={cx(table.right, table.hideSm, s.colFee)}>
                    <Amount value={c.fee} decimals={2} unit={false} />
                  </td>
                  {destinations && (
                    <td className={table.hideSm}>
                      {!c.to ? null : c.asFlux ? (
                        <AsFlux to={c.to} own={own} />
                      ) : (
                        <Elsewhere value={c.to} href={chain.account(c.to)} />
                      )}
                    </td>
                  )}
                  <td>
                    {!c.txid ? null : c.asFlux ? (
                      <Link to="/tx/$txid" params={{ txid: c.txid }} className="mono">
                        {shorten(c.txid, 8, 6)}
                      </Link>
                    ) : (
                      <Elsewhere value={c.txid} href={chain.transaction(c.txid)} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.buttons}
    </>
  );
}

function ClaimsBody({
  address,
  claims,
  mining,
  records,
  airdrops,
}: {
  address: string;
  claims: Claims;
  mining: MiningSummary;
  records: readonly ClaimRecord[];
  airdrops: readonly SnapshotClaim[];
}) {
  // Claims paid as FLUX went to no address on the chain, so there is nothing to read there.
  const targets = claims.chains.flatMap((c) =>
    READERS[c.chain]
      ? c.paidTo
          .filter((d) => !d.asFlux)
          .slice(0, MOST_ADDRESSES)
          .map((d) => ({ chain: c.chain, address: d.address }))
      : [],
  );
  const asFlux = records.reduce((sum, r) => (r.asFlux ? sum + r.amount : sum), 0n);
  const balances = useBalances(targets);
  const on = (chain: string) => balances.filter((_, i) => targets[i]!.chain === chain);
  const unread = balances.some((b) => b.isError);
  // Most addresses had no airdrop; a column of "None" would only be noise.
  const airdropped = claims.chains.some((c) => c.airdrop);
  // Nor does a column of dashes, or one that says "here" on every row, when all of it was paid as FLUX.
  const held = targets.length > 0;
  const destinations = elsewhere(
    claims.chains.flatMap((c) => c.paidTo),
    address,
  );

  return (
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
          {asFlux > 0n && (
            <dd className={s.claimHint}>
              {asFlux >= claims.claimed ? (
                destinations ? (
                  "All of it paid as FLUX, on this chain"
                ) : (
                  "All of it paid as FLUX, to this address"
                )
              ) : (
                <>
                  <Amount value={asFlux} decimals={2} /> paid as FLUX on this chain
                </>
              )}
            </dd>
          )}
        </div>
        {held && (
          <div>
            <dt>Held there now</dt>
            <dd>
              {balances.some((b) => b.isPending && !b.isError) ? (
                "…"
              ) : (
                <Amount value={total(balances)} decimals={2} minor />
              )}
            </dd>
            <dd className={s.claimHint}>
              {unread ? "Some chains could not be read" : "What the paid addresses hold, from any source"}
            </dd>
          </div>
        )}
        {mining.mined > 0n && (
          <div>
            <dt>Earned per chain</dt>
            <dd>
              <Amount value={mining.perChain} decimals={2} minor />
            </dd>
            <dd className={s.claimHint}>
              A tenth of <Amount value={mining.mined} decimals={0} /> in block rewards since block 825,000
            </dd>
          </div>
        )}
      </dl>

      <div className={cx(table.scroll, s.chainScroll)}>
        <table className={cx(table.table, s.claims, s.compact)}>
          <thead>
            <tr>
              <th scope="col">Chain</th>
              <th scope="col" className={table.right}>
                To claim
              </th>
              <th scope="col" className={table.right}>
                Claimed
              </th>
              <th scope="col" className={cx(table.hideSm, s.colShare)}>
                Share claimed
              </th>
              {airdropped && (
                <th scope="col" className={cx(table.hideSm, s.colAirdrop)}>
                  Airdrop
                </th>
              )}
              {destinations && (
                <th scope="col" className={table.hideSm}>
                  Paid to
                </th>
              )}
              {held && (
                <th scope="col" className={table.right}>
                  Held now
                </th>
              )}
              <th scope="col" className={cx(table.right, table.hideSm, s.colFees)}>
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
                <td className={cx(table.hideSm, s.shareCell, s.colShare)}>
                  {c.mining && mining.perChain > 0n ? (
                    <Meter
                      fraction={Number(c.mining.claimed) / Number(mining.perChain)}
                      label={`${c.name}: share of block rewards claimed`}
                    />
                  ) : (
                    <span className="muted">None</span>
                  )}
                </td>
                {airdropped && (
                  <td className={cx(table.hideSm, s.colAirdrop)}>
                    <Airdrop airdrop={c.airdrop} />
                  </td>
                )}
                {destinations && (
                  <td className={table.hideSm}>
                    {c.paidTo[0] ? (
                      <>
                        {c.paidTo[0].asFlux ? (
                          <AsFlux to={c.paidTo[0].address} own={address} />
                        ) : (
                          <Elsewhere value={c.paidTo[0].address} href={chainOf(c.chain).account(c.paidTo[0].address)} />
                        )}
                        {c.paidTo.length > 1 && (
                          <span className="muted" title={c.paidTo.map((d) => d.address).join("\n")}>
                            {" "}
                            +{c.paidTo.length - 1}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="muted">None</span>
                    )}
                  </td>
                )}
                {held && (
                  <td className={table.right}>
                    <Held balances={on(c.chain)} />
                  </td>
                )}
                <td className={cx(table.right, table.hideSm, s.colFees)}>
                  <Amount value={c.fees} decimals={2} unit={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <History claims={paidOut(records, airdrops)} own={address} />

      <p className={s.claimNote}>
        Claims are made in Zelcore, in the Fusion app, and each pays its chain's fee.{" "}
        <a href={GUIDE} target="_blank" rel="noopener noreferrer">
          How to claim
        </a>
        {mining.isMiner && ". Fusion whitelists mining pools before they can claim their share"}
      </p>
    </>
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

  const claims = data ? claimsByChain(data.mining, data.airdrops, active.data ?? null, data.records) : null;

  return (
    <Fold
      id="address.parallel"
      title="Parallel assets"
      summary={
        claims && (
          <>
            <Amount value={claims.toClaim} decimals={2} /> to claim, <Amount value={claims.claimed} decimals={2} />{" "}
            claimed
          </>
        )
      }
    >
      <Panel title="Parallel assets" subtitle="FLUX on other chains, from Flux Fusion">
        {data && claims ? (
          <ClaimsBody
            address={address}
            claims={claims}
            mining={data.mining}
            records={data.records}
            airdrops={data.airdrops}
          />
        ) : fusion.isError ? (
          <ErrorState error={fusion.error} retry={() => fusion.refetch()} />
        ) : (
          <Skeleton height={260} />
        )}
      </Panel>
    </Fold>
  );
}
