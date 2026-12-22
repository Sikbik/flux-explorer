/**
 * One running simulation: the network from its first day to the present, kept up to date as time passes.
 */
import { type DayStats, type NodeEntry, type NodeHistory, type Status, type Supply, TIERS } from "@/data/contract";
import { nextTask } from "../../net/time";
import { Chain } from "./chain";
import { Ledger } from "./ledger";
import { Names } from "./names";
import { DAY_SECONDS, type DayTotals, SLOT_SECONDS, World, type WorldConfig } from "./world";

export interface SimulationOptions extends WorldConfig {
  /** how many times faster than the real network new blocks arrive; the past is not affected */
  speed: number;
  /** the current time in milliseconds */
  now: () => number;
}

/** Work this long before letting the page draw. */
const SLICE_MS = 12;
/** Blocks are never further apart than this, seconds. */
const LONGEST_GAP = 120;
const SLOTS_PER_DAY = DAY_SECONDS / SLOT_SECONDS;

export class Simulation {
  readonly world: World;
  readonly names: Names;
  readonly ledger: Ledger;
  readonly chain: Chain;
  /** when the simulation was opened, seconds; from then on it may run faster than the clock */
  private readonly opened: number;

  private constructor(private readonly options: SimulationOptions) {
    this.opened = options.now() / 1000;
    this.world = new World(options);
    this.names = new Names(this.world);
    this.ledger = new Ledger(this.world, this.names);
    this.chain = new Chain(this.world, this.names, this.ledger, (height) =>
      Math.floor(this.clockTime(this.world.timeOf(height))),
    );
  }

  /** Runs everything up to the present: about a million blocks, a fraction of a second of work. */
  static async open(options: SimulationOptions): Promise<Simulation> {
    const simulation = new Simulation(options);
    while (!simulation.catchUp(SLICE_MS)) await nextTask();
    return simulation;
  }

  // Time

  private clockTime(simulated: number): number {
    const { opened } = this;
    return simulated <= opened ? simulated : opened + (simulated - opened) / this.options.speed;
  }

  private simulatedTime(clock: number): number {
    const { opened } = this;
    return clock <= opened ? clock : opened + (clock - opened) * this.options.speed;
  }

  /** Adds the blocks that are due, for at most `budget` milliseconds. Returns whether it is up to date. */
  private catchUp(budget: number): boolean {
    const { world } = this;
    const now = this.simulatedTime(this.options.now() / 1000);
    const stop = performance.now() + budget;
    do {
      for (let n = 0; n < 256; n++) {
        if (now - world.timeOf(world.tip) < LONGEST_GAP && world.nextTime() > now) return true;
        world.step();
      }
    } while (performance.now() < stop);
    return false;
  }

  /** Adds the blocks that are due. */
  sync(): this {
    this.catchUp(Number.POSITIVE_INFINITY);
    return this;
  }

  /** Milliseconds until the next block. */
  untilNext(): number {
    return Math.max(0, this.clockTime(this.world.nextTime()) * 1000 - this.options.now());
  }

  // Network

  /** Active nodes of a tier in the order in which they are paid. */
  *queue(tier: number): Generator<number> {
    const queue = this.world.queues[tier]!;
    for (let i = 0; i < queue.size; i++) {
      const node = queue.at(i);
      // A node that left keeps its place until it comes up.
      if (this.world.nodeLeft.at[node] === 0) yield node;
    }
  }

  status(): Status {
    const { world, chain } = this;
    const nextPayees: Status["nextPayees"] = {};
    for (const [i, tier] of TIERS.entries()) {
      for (const node of this.queue(i)) {
        nextPayees[tier] = chain.nodeRef(node);
        break;
      }
    }
    return {
      network: "test",
      height: world.tip,
      hash: chain.hashOf(world.tip),
      time: chain.timeOf(world.tip),
      headers: world.tip,
      synced: true,
      supply: this.supply(world.minted, world.sapling, world.sprout),
      nodes: { ...world.activeCounts },
      nextPayees,
      version: "simulation",
    };
  }

  private supply(minted: number, sapling: number, sprout: number): Supply {
    const transparent = this.world.openingSupply + BigInt(minted) - BigInt(sapling) - BigInt(sprout);
    return { transparent: transparent.toString(), sprout: String(sprout), sapling: String(sapling) };
  }

  /** Every confirmed node with its place in the payment queue of its tier. */
  registry(): NodeEntry[] {
    return TIERS.flatMap((_, tier) => Array.from(this.queue(tier), (node, rank) => this.entry(node, rank)));
  }

  /** A node as it is, or as it was when it left, and what became of it since its first day. */
  history(node: number): NodeHistory {
    const { world, chain, ledger } = this;
    const tier = world.nodeTier.at[node]!;
    const left = world.nodeLeft.at[node]!;
    const rank = left === 0 ? [...this.queue(tier)].indexOf(node) : -1;
    const history: NodeHistory = {
      ...this.entry(node, rank),
      rank: rank < 0 ? null : rank,
      left: left === 0 ? null : left,
      producedBlocks: [],
      payouts: [],
    };
    const paid = world.payees[tier]!.at;
    for (let height = world.first + 1; height <= world.tip; height++) {
      const i = height - world.first;
      if (world.producers.at[i] === node) history.producedBlocks.push(height);
      if (paid[i] === node) {
        history.payouts.push({ height, time: chain.timeOf(height), value: String(ledger.tierReward(height, tier)) });
      }
    }
    return history;
  }

  private entry(node: number, rank: number): NodeEntry {
    const { world, names, chain } = this;
    const operator = world.nodeOperator.at[node]!;
    return {
      collateral: names.collateral(node),
      tier: chain.tierOf(node),
      ip: chain.ip(node),
      address: names.address(operator),
      pubkey: names.publicKey(operator),
      amount: String(world.collateralOf(node)),
      added: world.nodeStarted.at[node]!,
      confirmed: world.nodeConfirmed.at[node]!,
      lastConfirmed: world.lastConfirmation(node),
      lastPaid: world.nodePaid.at[node]!,
      rank,
    };
  }

  /** Days up to today by the clock; a fast simulation is ahead of it. */
  days(from: string, to: string): DayStats[] {
    const { world, options } = this;
    const today = dayOf(options.now() / 1000);
    return world.days
      .map((day, n) => ({ day, date: dayOf(options.start + n * DAY_SECONDS), over: n < world.days.length - 1 }))
      .filter(({ date }) => date >= from && date <= to && date <= today)
      .map(({ day, date, over }) => this.dayStats(day, date, over));
  }

  private dayStats(day: DayTotals, date: string, over: boolean): DayStats {
    const { blocks, transfer, app, shielded, start, confirm } = day;
    return {
      date,
      blocks,
      // Today still has slots to come.
      missedSlots: over ? SLOTS_PER_DAY - blocks : null,
      txs: {
        total: blocks + transfer + app + shielded + start + confirm,
        coinbase: blocks,
        transfer,
        app,
        shielded,
        start,
        confirm,
      },
      transferred: String(day.transferred),
      fees: String(day.fees),
      minted: String(day.minted),
      supply: this.supply(day.mintedSoFar, day.sapling, day.sprout),
      activeAddresses: day.active,
      newAddresses: day.fresh,
      nodes: { ...day.nodes },
    };
  }
}

const dayOf = (time: number): string => new Date(time * 1000).toISOString().slice(0, 10);
