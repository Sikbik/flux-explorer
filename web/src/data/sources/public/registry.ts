/**
 * The FluxNode registry, kept current from blocks. The full list is 4 MB, but between two downloads
 * everything that changes is written in the blocks: who was paid, who confirmed (and from which IP),
 * whose collateral was spent. So the list is loaded once and then follows the chain.
 *
 * The payment order is the daemon's own (FluxnodeListData in fluxnode.h).
 */
import { CONFIRM_EXPIRY_BLOCKS, START_EXPIRY_BLOCKS, TIER_INFO } from "@/chain/protocol";
import {
  type Block,
  type Height,
  type NodeEntry,
  type NodeRef,
  type Payout,
  type Registry,
  TIERS,
  type Tier,
  type TierCounts,
} from "@/data/contract";
import type { DecodedBlock } from "./rawblock";

/** Orders by outpoint the way the daemon does: the transaction ID is compared from its last byte. */
function compareCollateral(a: string, b: string): number {
  for (let i = 62; i >= 0; i -= 2) {
    const x = a.slice(i, i + 2);
    const y = b.slice(i, i + 2);
    if (x !== y) return x < y ? -1 : 1;
  }
  return Number(a.slice(65)) - Number(b.slice(65));
}

/** Longest since the last payment first; a node never paid counts from its confirmation. */
export function comparePayment(a: NodeEntry, b: NodeEntry): number {
  const difference = (a.lastPaid || a.confirmed) - (b.lastPaid || b.confirmed);
  if (difference !== 0) return difference;
  if (a.lastPaid && !b.lastPaid) return 1;
  if (!a.lastPaid && b.lastPaid) return -1;
  return compareCollateral(a.collateral, b.collateral);
}

export const nodeRef = ({ collateral, tier, ip, address }: NodeEntry): NodeRef => ({
  collateral,
  tier,
  ip: ip || null,
  address,
});

/**
 * Nodes join and leave during a pass, so counting back drifts. Measured on mainnet: at most 2% of a
 * pass for each one, while an unrelated node could be anywhere in the pass.
 */
const DRIFT_PER_PASS = 0.02;
const MAX_DRIFT = 0.15;

/** How far back payments are remembered, in blocks: more than three days, several passes of today's queues. */
const PAID_KEPT = 10_000;
/** Blocks this deep are not replaced any more. */
const FOLLOWED_KEPT = 100;

const isTier = (role: Payout["role"]): role is Tier => (TIERS as readonly string[]).includes(role);

const payeeKey = (tier: Tier, address: string | null) => `${tier}@${address}`;

export class NodeRegistry {
  height: Height = 0;
  private readonly nodes = new Map<string, NodeEntry>();
  private readonly queues: Record<Tier, NodeEntry[]> = { cumulus: [], nimbus: [], stratus: [] };
  /** who was paid at a height; survives the node being paid again or leaving */
  private readonly paid: Record<Tier, Map<Height, NodeEntry>> = {
    cumulus: new Map(),
    nimbus: new Map(),
    stratus: new Map(),
  };
  /** start transactions seen, for the nodes that confirm later; kept until they lapse */
  private readonly started = new Map<string, { address: string | null; pubkey: string; height: Height }>();
  /** hashes of the blocks followed since the list was loaded */
  private readonly followed = new Map<Height, string>();
  private byPayee: Map<string, NodeEntry[]> | null = null;
  private snapshot: Registry | null = null;

  /** `previous` followed the chain until now, and remembers what a list does not tell. */
  constructor(entries: readonly NodeEntry[], previous?: NodeRegistry) {
    for (const entry of entries) {
      const node = { ...entry };
      this.nodes.set(node.collateral, node);
      this.queues[node.tier].push(node);
      // One node of each tier is paid in every block, so the newest payment dates the list.
      if (node.lastPaid > this.height) this.height = node.lastPaid;
      if (node.lastPaid > 0) this.paid[node.tier].set(node.lastPaid, node);
    }
    if (previous) this.remember(previous);
    this.sort();
  }

  /**
   * Takes over older payments, and starts. A new list can be some blocks behind the previous one. Those blocks
   * are applied again, so their payments must not count as recorded: that would leave the paid nodes in front.
   */
  private remember(previous: NodeRegistry): void {
    for (const tier of TIERS) {
      for (const [height, node] of previous.paid[tier]) {
        const recent = height <= this.height && height > this.height - PAID_KEPT;
        if (recent && !this.paid[tier].has(height)) this.paid[tier].set(height, node);
      }
    }
    for (const [collateral, start] of previous.started) this.started.set(collateral, start);
  }

  find(collateral: string): NodeEntry | undefined {
    return this.nodes.get(collateral);
  }

  get counts(): TierCounts {
    return {
      cumulus: this.queues.cumulus.length,
      nimbus: this.queues.nimbus.length,
      stratus: this.queues.stratus.length,
    };
  }

  get nextPayees(): Partial<Record<Tier, NodeRef>> {
    const next: Partial<Record<Tier, NodeRef>> = {};
    for (const tier of TIERS) {
      const head = this.queues[tier][0];
      if (head) next[tier] = nodeRef(head);
    }
    return next;
  }

  /** A copy with ranks, safe to hand out. */
  list(): Registry {
    this.snapshot ??= {
      height: this.height,
      nodes: TIERS.flatMap((tier) => this.queues[tier].map((node, rank) => ({ ...node, rank }))),
    };
    return this.snapshot;
  }

  /** Whether the registry already accounts for this block. */
  covers(height: Height, hash: string): boolean {
    return height <= this.height && (this.followed.get(height) ?? hash) === hash;
  }

  /**
   * Follows one block. False when blocks in between are missing. A block that replaces one already
   * followed takes its place: the queue decides who is paid, so competing blocks pay the same nodes.
   */
  apply(raw: DecodedBlock, payouts: readonly Payout[]): boolean {
    const height = raw.height;
    if (height > this.height + 1) return false;
    if (this.covers(height, raw.hash)) return true;
    this.followed.set(height, raw.hash);
    this.forget(height);

    for (const { role: tier, address } of payouts) {
      if (!isTier(tier) || this.paid[tier].get(height)?.address === address) continue;
      const node = this.queues[tier].find((n) => n.address === address);
      if (!node) continue;
      node.lastPaid = height;
      this.paid[tier].set(height, node);
    }

    for (const tx of raw.txs) {
      for (const outpoint of tx.spends) this.remove(outpoint);
      if (!tx.node) continue;
      const { type, collateral, ip, tier, updateType, address, pubkey } = tx.node;
      if (type === "start") {
        this.started.set(collateral, { address, pubkey: pubkey ?? "", height });
        continue;
      }
      const node = this.nodes.get(collateral);
      if (node) {
        node.lastConfirmed = height;
        if (ip) node.ip = ip;
      } else if (updateType === "initial" && tier) {
        this.join(collateral, tier, ip ?? "", height);
      }
    }

    for (const node of [...this.nodes.values()]) {
      if (height - node.lastConfirmed > CONFIRM_EXPIRY_BLOCKS) this.remove(node.collateral);
    }
    this.height = height;
    this.sort();
    return true;
  }

  /** Drops what is too old to matter, so that a page that stays open for weeks does not grow. */
  private forget(height: Height): void {
    this.followed.delete(height - FOLLOWED_KEPT);
    for (const tier of TIERS) this.paid[tier].delete(height - PAID_KEPT);
    for (const [collateral, start] of this.started) {
      if (height - start.height > START_EXPIRY_BLOCKS) this.started.delete(collateral);
    }
  }

  /** A node whose start was not seen lacks its address, so it waits for the next full list. */
  private join(collateral: string, tier: Tier, ip: string, height: Height): void {
    const start = this.started.get(collateral);
    if (!start) return;
    const node: NodeEntry = {
      collateral,
      tier,
      ip,
      address: start.address,
      pubkey: start.pubkey,
      amount: TIER_INFO[tier].collateral.toString(),
      added: start.height,
      confirmed: height,
      lastConfirmed: height,
      lastPaid: 0,
      rank: 0,
    };
    this.nodes.set(collateral, node);
    this.queues[tier].push(node);
  }

  private remove(collateral: string): void {
    const node = this.nodes.get(collateral);
    if (!node) return;
    this.nodes.delete(collateral);
    this.queues[node.tier] = this.queues[node.tier].filter((n) => n !== node);
  }

  private sort(): void {
    for (const tier of TIERS) this.queues[tier].sort(comparePayment);
    this.snapshot = null;
    this.byPayee = null;
  }

  /**
   * The node behind a tier payout, when that is certain or as good as certain:
   * - the list says who was paid at that height; or
   * - for older blocks, the address has a single node of the tier, it was already confirmed, and
   *   counting back from its latest payment in full passes of the queue leads to that very height.
   */
  payee(height: Height, tier: Tier, address: string | null): NodeRef | undefined {
    const recorded = this.paid[tier].get(height);
    if (recorded) return recorded.address === address ? nodeRef(recorded) : undefined;
    this.byPayee ??= Map.groupBy(this.nodes.values(), (n) => payeeKey(n.tier, n.address));
    const candidates = this.byPayee.get(payeeKey(tier, address));
    const node = candidates?.length === 1 ? candidates[0] : undefined;
    if (!node || node.confirmed > height || node.lastPaid <= height) return undefined;
    const passes = (node.lastPaid - height) / this.queues[tier].length;
    const whole = Math.round(passes);
    const drift = Math.min(MAX_DRIFT, DRIFT_PER_PASS * whole);
    return whole >= 1 && Math.abs(passes - whole) <= drift ? nodeRef(node) : undefined;
  }

  /** Adds what the registry knows about the nodes in a block. The block itself is not changed. */
  annotate<T extends Pick<Block, "height" | "producer" | "payouts">>(block: T): T {
    return {
      ...block,
      producer: block.producer && this.describe(block.producer),
      payouts: block.payouts.map((payout) => {
        const node = isTier(payout.role) && this.payee(block.height, payout.role, payout.address);
        return node ? { ...payout, node } : payout;
      }),
    };
  }

  /** Fills the gaps in a reference; what the block itself states wins. */
  describe(ref: NodeRef): NodeRef {
    const node = this.nodes.get(ref.collateral);
    if (!node) return ref;
    return {
      collateral: ref.collateral,
      tier: ref.tier ?? node.tier,
      ip: ref.ip ?? (node.ip || null),
      address: ref.address ?? node.address,
    };
  }
}
