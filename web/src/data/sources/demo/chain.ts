/**
 * Builds the blocks and transactions of the simulation in the contract's shapes. Blocks are real in form:
 * the ID is the hash of a proper header, the header commits to the transactions, and the producer signs it,
 * so the explorer's own checks (chain/verify.ts) pass.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { merkleRoot } from "@/chain/verify";
import {
  type Block,
  type BlockSummary,
  type BlockTx,
  type FluxNodeOp,
  type Hash,
  type Height,
  type KindCounts,
  type NodeRef,
  type Payout,
  type ShieldedPart,
  TIERS,
  type Tier,
  type Transaction,
  type TxInput,
  type TxKind,
  type TxOutput,
} from "@/data/contract";
import { nextTask } from "../../net/time";
import { type Coin, type Ledger, TIER_OUTPUT } from "./ledger";
import type { Names, TxName } from "./names";
import { hostIp } from "./places";
import { encodeId, hash, hex32 } from "./random";
import { Account, CONFIRM_EVERY, Move, NOBODY, type World } from "./world";

/**
 * A block ID depends on the one before it, all the way back. To open any block without computing a million
 * others, the header of every 256th block names a made-up predecessor, and the chain of hashes starts there.
 */
const LINK_EVERY = 256;
/** How far back a block ID that has not been seen yet is searched. */
const SEARCH_DEPTH = 20_000;
const SEARCH_SLICE_MS = 10;

const PON_VERSION = 100;
const HEADER_BYTES = 217;

/** The kind of a stored transaction. */
export function kindOf(move: number): TxKind {
  if (move === Move.app) return "app";
  if (move === Move.start) return "start";
  return move >= Move.shield ? "shielded" : "transfer";
}

const NOT_SHIELDED: ShieldedPart = {
  saplingBalance: "0",
  saplingSpends: 0,
  saplingOutputs: 0,
  joinSplits: 0,
  sproutIn: "0",
  sproutOut: "0",
};

interface Header {
  hash: Hash;
  /** as the header has it, see LINK_EVERY */
  previousHash: Hash;
  merkleRoot: Hash;
}

/** A block without its links to others and its signature. */
interface Outline {
  summary: BlockSummary;
  txs: BlockTx[];
}

export class Chain {
  private readonly headers = new Map<Height, Header>();
  private readonly heights = new Map<Hash, Height>();
  private readonly blockKey: number;

  constructor(
    private readonly world: World,
    private readonly names: Names,
    private readonly ledger: Ledger,
    /** block time; differs from the simulation's own while it runs faster than real time */
    readonly timeOf: (height: Height) => number,
  ) {
    this.blockKey = hash(world.config.seed, 0xb10c);
  }

  // Nodes

  ip(node: number): string {
    const port = this.world.nodePort.at[node]!;
    // The default port is left out, as on chain.
    return hostIp(this.world.nodeHost.at[node]!) + (port === 0 ? "" : `:${16_127 + port * 10}`);
  }

  tierOf(node: number): Tier {
    return TIERS[this.world.nodeTier.at[node]!]!;
  }

  nodeRef(node: number): NodeRef {
    return {
      collateral: this.names.collateral(node),
      tier: this.tierOf(node),
      ip: this.ip(node),
      address: this.names.address(this.world.nodeOperator.at[node]!),
    };
  }

  // Block parts

  /** Nodes that confirm in a block. */
  confirming(height: Height): number[] {
    return this.world.confirming[height % CONFIRM_EVERY]!.filter((node) => this.world.confirmsAt(node, height));
  }

  private txids(height: Height): Hash[] {
    const { world, names } = this;
    const ids = [names.coinbase(height)];
    if (height === world.first) {
      for (let i = 0; i < world.openings.length; i++) ids.push(names.opening(i));
      return ids;
    }
    for (const node of this.confirming(height)) ids.push(names.confirm(height, node));
    const [from, to] = this.ledger.storedIn(height);
    for (let tx = from; tx < to; tx++) ids.push(names.stored(tx));
    return ids;
  }

  private bits(height: Height): string {
    // The target moves a little with every block.
    return `1f${(0x64_0000 + (hash(this.blockKey, height >> 3, 7) % 0x4_0000)).toString(16)}`;
  }

  private saplingRoot(height: Height): Hash {
    return encodeId(this.blockKey ^ 1, height >> 9, 1);
  }

  /** Double SHA-256 over the header, starting from the last block whose predecessor is known. */
  private header(height: Height): Header {
    const { world } = this;
    const known = this.headers.get(height);
    if (known) return known;
    let from = height;
    while (from > world.first && from % LINK_EVERY !== 0 && !this.headers.has(from - 1)) from--;
    let header: Header | undefined;
    for (let h = from; h <= height; h++) header = this.makeHeader(h);
    return header!;
  }

  private makeHeader(height: Height): Header {
    const linked = height !== this.world.first && height % LINK_EVERY !== 0;
    const previousHash = linked ? this.headers.get(height - 1)!.hash : encodeId(this.blockKey, height, 2);
    const root = merkleRoot(this.txids(height))!;
    const digest = sha256(sha256(this.headerBytes(height, previousHash, root)));
    const header = { hash: bytesToHex(digest.reverse()), previousHash, merkleRoot: root };
    this.headers.set(height, header);
    this.heights.set(header.hash, height);
    return header;
  }

  /** The bytes a block ID commits to: the header up to the signature. */
  private headerBytes(height: Height, previousHash: Hash, root: Hash): Uint8Array {
    const [txid = "", vout] = this.names.collateral(this.producerOf(height)).split(":");
    return concatBytes(
      littleEndian(PON_VERSION),
      reversed(previousHash),
      reversed(root),
      reversed(this.saplingRoot(height)),
      littleEndian(this.timeOf(height)),
      littleEndian(Number.parseInt(this.bits(height), 16)),
      reversed(txid),
      littleEndian(Number(vout)),
    );
  }

  hashOf(height: Height): Hash {
    return this.header(height).hash;
  }

  /** The height of a block ID: known if it has been shown, otherwise searched among recent blocks. */
  async heightOf(id: Hash, signal?: AbortSignal): Promise<Height | null> {
    const known = this.heights.get(id);
    if (known !== undefined) return known;
    // Transaction IDs can be told apart at once.
    if (this.names.parseTx(id)) return null;
    const { tip, first } = this.world;
    let stop = performance.now() + SEARCH_SLICE_MS;
    for (let top = tip; top > Math.max(first, tip - SEARCH_DEPTH); top -= LINK_EVERY) {
      for (let height = Math.max(first, top - LINK_EVERY + 1); height <= top; height++) {
        if (this.hashOf(height) === id) return height;
        if (performance.now() > stop) {
          await nextTask();
          signal?.throwIfAborted();
          stop = performance.now() + SEARCH_SLICE_MS;
        }
      }
    }
    return null;
  }

  private producerOf(height: Height): number {
    return this.world.producers.at[height - this.world.first]!;
  }

  // Blocks

  summary(height: Height): BlockSummary {
    return this.outline(height).summary;
  }

  private outline(height: Height): Outline {
    const { world, names, ledger } = this;
    const opening = height === world.first;
    const payouts = opening ? this.openingPayouts() : this.payouts(height);
    const reward = payouts.reduce((sum, payout) => sum + BigInt(payout.value), 0n).toString();
    const coinbase: BlockTx = {
      txid: names.coinbase(height),
      kind: "coinbase",
      value: reward,
      inputs: 1,
      outputs: payouts.length,
    };
    const others = opening ? this.openingTxs() : this.blockTxs(height);
    const kinds: KindCounts = { coinbase: 1, transfer: 0, confirm: 0, start: 0, shielded: 0, app: 0 };
    let transferred = 0n;
    let size = HEADER_BYTES + coinbaseBytes(payouts.length);
    for (const { tx, bytes } of others) {
      kinds[tx.kind]++;
      transferred += BigInt(tx.value);
      size += bytes;
    }
    const txs = [coinbase, ...others.map(({ tx }) => tx)];
    const summary: BlockSummary = {
      height,
      hash: this.hashOf(height),
      time: this.timeOf(height),
      size,
      type: "pon",
      txCount: txs.length,
      kinds,
      transferred: transferred.toString(),
      fees: String(ledger.feesIn(height)),
      reward,
      producer: this.nodeRef(this.producerOf(height)),
      payouts,
    };
    return { summary, txs };
  }

  block(height: Height): Block {
    const { world, names } = this;
    const { summary, txs } = this.outline(height);
    const { previousHash, merkleRoot: root } = this.header(height);
    const operator = world.nodeOperator.at[this.producerOf(height)]!;
    const bytes = this.headerBytes(height, previousHash, root);
    const digest = sha256(sha256(bytes));
    const signature = secp256k1.sign(digest, names.secretKey(operator), { prehash: false, format: "der" });
    return {
      ...summary,
      version: PON_VERSION,
      previousHash: height === world.first ? null : this.hashOf(height - 1),
      nextHash: height < world.tip ? this.hashOf(height + 1) : null,
      merkleRoot: root,
      saplingRoot: this.saplingRoot(height),
      bits: this.bits(height),
      confirmations: world.tip - height + 1,
      signature: bytesToHex(signature),
      producerPubKey: names.publicKey(operator),
      header: bytesToHex(concatBytes(bytes, Uint8Array.of(signature.length), signature)),
      txs,
    };
  }

  private payouts(height: Height): Payout[] {
    const { names, ledger, world } = this;
    return [
      {
        role: "dev",
        address: names.address(Account.devFund),
        value: String(ledger.devFundReward(height)),
      },
      ...TIERS.map((role, tier): Payout => {
        const node = ledger.payeeOf(height, tier);
        return {
          role,
          address: names.address(world.nodeOperator.at[node]!),
          value: String(ledger.tierReward(height, tier)),
          node: this.nodeRef(node),
        };
      }),
    ];
  }

  private openingPayouts(): Payout[] {
    const { world, names } = this;
    return [{ role: "fund", address: names.address(Account.genesis), value: world.openingSupply.toString() }];
  }

  private blockTxs(height: Height): { tx: BlockTx; bytes: number }[] {
    const { names, ledger } = this;
    const confirms = this.confirming(height).map((node) => {
      const ref = this.nodeRef(node);
      const tx: BlockTx = {
        txid: names.confirm(height, node),
        kind: "confirm",
        value: "0",
        inputs: 0,
        outputs: 0,
        node: ref,
      };
      return { tx, bytes: 186 + ref.ip!.length };
    });
    const [from, to] = ledger.storedIn(height);
    return [...confirms, ...Array.from({ length: to - from }, (_, i) => this.storedTx(from + i))];
  }

  private storedTx(tx: number): { tx: BlockTx; bytes: number } {
    const { world, names } = this;
    const move = world.txMove.at[tx]!;
    const outputs = this.outputsOf(tx);
    const value = outputs.reduce((sum, output) => sum + output.value, 0);
    const inputs = world.txInputs.at[tx]!;
    return {
      tx: {
        txid: names.stored(tx),
        kind: kindOf(move),
        value: String(value),
        inputs,
        outputs: outputs.length + (move === Move.app ? 1 : 0),
        ...(move === Move.start && { node: { ...this.nodeRef(world.txNode.at[tx]!), ip: null } }),
      },
      bytes: this.bytesOf(move, inputs, outputs.length),
    };
  }

  private bytesOf(move: number, inputs: number, outputs: number): number {
    const base = 29 + inputs * 148 + outputs * 34;
    if (move === Move.start) return 277;
    if (move === Move.app) return base + 75;
    if (move === Move.shield) return base + 2 * 948 + 64;
    if (move === Move.unshield) return base + 384 + 948 + 64;
    if (move === Move.unsprout) return base + 1_698 + 96;
    return base;
  }

  /** Outputs that belong to an account; an app payment also has one that carries its message. */
  private outputsOf(tx: number): { account: number; value: number; change: boolean }[] {
    const { world } = this;
    const outputs = [];
    const to = world.txTo.at[tx]!;
    if (to !== NOBODY) outputs.push({ account: to, value: world.txAmount.at[tx]!, change: false });
    const change = world.txChange.at[tx]!;
    if (change > 0) outputs.push({ account: world.txFrom.at[tx]!, value: change, change: true });
    return outputs;
  }

  private openingTxs(): { tx: BlockTx; bytes: number }[] {
    return this.world.openings.map((_, i) => {
      const { txid, kind, inputs, outputs, size } = this.openingTx(i);
      const value = outputs.reduce((sum, output) => sum + BigInt(output.value), 0n).toString();
      return { tx: { txid, kind, value, inputs: inputs.length, outputs: outputs.length }, bytes: size! };
    });
  }

  // Transactions

  tx(name: TxName): Transaction {
    switch (name.type) {
      case "coinbase":
        return this.coinbaseTx(name.height);
      case "confirm":
        return this.confirmTx(name.height, name.node);
      case "stored":
        return this.fullTx(name.tx);
      case "opening":
        return this.openingTx(name.opening);
    }
  }

  private frame(txid: Hash, height: Height, kind: TxKind, size: number): Transaction {
    return {
      txid,
      version: kind === "confirm" || kind === "start" ? 5 : 4,
      kind,
      block: { height, hash: this.hashOf(height), time: this.timeOf(height) },
      confirmations: this.world.tip - height + 1,
      size,
      inputs: [],
      outputs: [],
      shielded: null,
      fluxnode: null,
      fee: "0",
    };
  }

  private spentBy(tx: number): TxOutput["spentBy"] {
    return tx < 0 ? null : { txid: this.names.stored(tx), height: this.world.txHeight.at[tx]! };
  }

  private output(n: number, account: number, value: string, spender: number): TxOutput {
    return {
      n,
      value,
      address: this.names.address(account),
      type: this.names.scriptKind(account),
      spentBy: this.spentBy(spender),
    };
  }

  private coinbaseTx(height: Height): Transaction {
    const { world, names, ledger } = this;
    const script = `03${reversedHex(height, 3)}00`;
    const opening = height === world.first;
    const payouts = opening ? this.openingPayouts() : this.payouts(height);
    const outputs = payouts.map((payout, n): TxOutput => {
      if (opening) {
        const first = this.output(0, Account.genesis, payout.value, -1);
        return { ...first, spentBy: { txid: names.opening(0), height } };
      }
      if (n === 0) return this.output(0, Account.devFund, payout.value, -1);
      const operator = world.nodeOperator.at[ledger.payeeOf(height, n - TIER_OUTPUT)]!;
      return this.output(n, operator, payout.value, ledger.payoutSpender(height, operator));
    });
    return {
      ...this.frame(names.coinbase(height), height, "coinbase", coinbaseBytes(outputs.length)),
      inputs: [{ coinbase: script, address: null, value: null }],
      outputs,
      fee: null,
    };
  }

  private nodeOp(type: "start" | "confirm", node: number, height: Height): FluxNodeOp {
    const time = this.timeOf(height);
    const signTime = time - 12 - (hash(this.blockKey, node, height) % 20);
    const confirm = type === "confirm";
    return {
      type,
      collateral: this.names.collateral(node),
      ip: confirm ? this.ip(node) : null,
      tier: this.tierOf(node),
      updateType: confirm ? (height === this.world.nodeConfirmed.at[node] ? "initial" : "update") : null,
      signTime,
      benchmarkTime: confirm ? signTime - (hash(this.blockKey, height, node) % 1_600) : null,
    };
  }

  private confirmTx(height: Height, node: number): Transaction {
    const size = 186 + this.ip(node).length;
    return {
      ...this.frame(this.names.confirm(height, node), height, "confirm", size),
      fluxnode: this.nodeOp("confirm", node, height),
    };
  }

  private input(coin: Coin): TxInput {
    return { txid: coin.txid, vout: coin.vout, address: this.names.address(coin.account), value: String(coin.value) };
  }

  private fullTx(tx: number): Transaction {
    const { world, names, ledger } = this;
    const move = world.txMove.at[tx]!;
    const height = world.txHeight.at[tx]!;
    const kind = kindOf(move);
    const own = this.outputsOf(tx);
    const size = this.bytesOf(move, world.txInputs.at[tx]!, own.length);
    const frame = this.frame(names.stored(tx), height, kind, size);
    if (move === Move.start) return { ...frame, fluxnode: this.nodeOp("start", world.txNode.at[tx]!, height) };

    const outputs = own.map(({ account, value, change }, n) =>
      this.output(n, account, String(value), ledger.spenderOf(tx, change)),
    );
    if (move === Move.app) {
      const message = encodeId(this.blockKey ^ 2, tx, 3);
      const data = bytesToHex(new TextEncoder().encode(message));
      outputs.push({ n: outputs.length, value: "0", address: null, type: "opreturn", data, spentBy: null });
    }
    return {
      ...frame,
      inputs: ledger.inputsOf(tx).map((coin) => this.input(coin)),
      outputs,
      shielded: this.shieldedPart(move, world.txAmount.at[tx]!, world.txFee.at[tx]!),
      fee: String(world.txFee.at[tx]!),
    };
  }

  private shieldedPart(move: number, amount: number, fee: number): ShieldedPart | null {
    // Where nobody transparent pays, the fee comes out of the pool.
    if (move === Move.shield) return { ...NOT_SHIELDED, saplingBalance: String(-amount), saplingOutputs: 2 };
    if (move === Move.unshield)
      return { ...NOT_SHIELDED, saplingBalance: String(amount + fee), saplingSpends: 1, saplingOutputs: 1 };
    if (move === Move.unsprout) return { ...NOT_SHIELDED, joinSplits: 1, sproutOut: String(amount + fee) };
    return null;
  }

  private openingTx(i: number): Transaction {
    const { world, names, ledger } = this;
    const rest = ledger.openingRest();
    const { type } = world.openings[i]!;
    const shielded = type === "sapling" || type === "sprout";
    const own = ledger.openingOutputs(i);
    const left = rest[i + 1];
    const outputs = own.flatMap(({ account, value }, n) =>
      account === NOBODY ? [] : [this.output(n, account, String(value), ledger.openingSpender(i, n))],
    );
    if (left) {
      const change = this.output(outputs.length, Account.genesis, left.toString(), -1);
      outputs.push({ ...change, spentBy: { txid: names.opening(i + 1), height: world.first } });
    }
    const previousChange =
      i === 0 ? 0 : ledger.openingOutputs(i - 1).filter(({ account }) => account !== NOBODY).length;
    const pool = shielded ? BigInt(own[0]!.value) : 0n;
    const size = 177 + outputs.length * 34 + (shielded ? 1_900 : 0);
    return {
      ...this.frame(names.opening(i), world.first, shielded ? "shielded" : "transfer", size),
      inputs: [
        {
          txid: i === 0 ? names.coinbase(world.first) : names.opening(i - 1),
          vout: previousChange,
          address: names.address(Account.genesis),
          value: rest[i]!.toString(),
        },
      ],
      outputs,
      shielded:
        type === "sapling"
          ? { ...NOT_SHIELDED, saplingBalance: (-pool).toString(), saplingOutputs: 2 }
          : type === "sprout"
            ? { ...NOT_SHIELDED, joinSplits: 1, sproutIn: pool.toString() }
            : null,
    };
  }
}

const coinbaseBytes = (outputs: number): number => 85 + 34 * outputs;

function littleEndian(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

/** Hashes are written backwards on the wire. */
const reversed = (id: Hash): Uint8Array => hexToBytes(id).reverse();

const reversedHex = (value: number, bytes: number): string =>
  bytesToHex(hexToBytes(hex32(value)).reverse().subarray(0, bytes));
