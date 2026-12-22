/**
 * Names for what the simulation counts: addresses for accounts, IDs for transactions, keys for nodes.
 * All of them can be read backwards, so nothing has to be indexed to find what an address or a
 * transaction ID in the address bar stands for.
 */
import { normalizeZ } from "@noble/curves/abstract/curve.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { numberToBytesBE } from "@noble/curves/utils.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS } from "@/chain/protocol";
import type { Height, ScriptKind } from "@/data/contract";
import { decodeAddress, encodeAddress } from "../../net/base58";
import { decodeId, encodeId, hash, hex32, scramble, unscramble } from "./random";
import { Account, type World } from "./world";

const APP_ADDRESS = APP_PAYMENT_ADDRESSES.at(-1)!.address;

/** What a transaction ID stands for. */
export type TxName =
  | { type: "coinbase"; height: Height }
  | { type: "confirm"; height: Height; node: number }
  | { type: "stored"; tx: number }
  | { type: "opening"; opening: number };

const COINBASE = 1;
const CONFIRM = 2;
const STORED = 3;
const OPENING = 4;
const KIND_SHIFT = 28;
const VALUE_MASK = 0x0fff_ffff;

const { Point } = secp256k1;

export class Names {
  private readonly txKey: number;
  private readonly addressKey: number;
  private readonly addresses = new Map<number, string>();
  private readonly keyBase: bigint;
  private publicKeys: string[] | null = null;

  constructor(private readonly world: World) {
    const { seed } = world.config;
    this.txKey = hash(seed, 0x7c1d);
    this.addressKey = hash(seed, 0xadd2);
    this.keyBase = BigInt(`0x${encodeId(hash(seed, 0x5ec2), 0, 0)}`) % (Point.Fn.ORDER - 1_000_000n);
  }

  // Transactions

  coinbase(height: Height): string {
    return encodeId(this.txKey, (COINBASE << KIND_SHIFT) | height, 0);
  }

  confirm(height: Height, node: number): string {
    return encodeId(this.txKey, (CONFIRM << KIND_SHIFT) | height, node);
  }

  stored(tx: number): string {
    return encodeId(this.txKey, STORED << KIND_SHIFT, tx);
  }

  opening(opening: number): string {
    return encodeId(this.txKey, OPENING << KIND_SHIFT, opening);
  }

  parseTx(txid: string): TxName | null {
    const { world } = this;
    const parts = decodeId(this.txKey, txid);
    if (!parts) return null;
    const [high, low] = parts;
    const height = high & VALUE_MASK;
    switch (high >>> KIND_SHIFT) {
      case COINBASE:
        return height >= world.first && height <= world.tip ? { type: "coinbase", height } : null;
      case CONFIRM:
        return low < world.nodeCount && world.confirmsAt(low, height) ? { type: "confirm", height, node: low } : null;
      case STORED:
        return low < world.txCount ? { type: "stored", tx: low } : null;
      case OPENING:
        return low < world.openings.length ? { type: "opening", opening: low } : null;
      default:
        return null;
    }
  }

  // Nodes

  /** The outpoint that identifies a node. */
  collateral(node: number): string {
    const funding = this.world.nodeFunding.at[node]!;
    const txid = funding >= 0 ? this.stored(funding) : this.opening(-1 - funding);
    return `${txid}:${this.world.nodeFundingOutput.at[node]!}`;
  }

  parseCollateral(outpoint: string): number | null {
    const match = /^([0-9a-f]{64}):(\d{1,4})$/.exec(outpoint);
    const name = match && this.parseTx(match[1]!);
    if (!name) return null;
    const output = Number(match[2]);
    if (name.type === "stored") {
      const node = this.world.txNode.at[name.tx]!;
      return output === 0 && this.world.nodeFunding.at[node] === name.tx ? node : null;
    }
    if (name.type !== "opening") return null;
    const opening = this.world.openings[name.opening]!;
    return opening.type === "nodes" ? (opening.nodes[output] ?? null) : null;
  }

  /** An operator uses one key for all its nodes, as most do. */
  secretKey(operator: number): Uint8Array {
    return numberToBytesBE(this.keyBase + BigInt(operator - Account.operator + 1), 32);
  }

  /** Neighbouring keys are one point addition apart, which is much faster than deriving each on its own. */
  publicKey(operator: number): string {
    if (!this.publicKeys) {
      const points = [];
      let point = Point.BASE.multiply(this.keyBase);
      for (let i = 0; i < this.world.config.operators; i++) {
        point = point.add(Point.BASE);
        points.push(point);
      }
      this.publicKeys = normalizeZ(Point, points).map((p) => bytesToHex(p.toBytes(true)));
    }
    return this.publicKeys[operator - Account.operator]!;
  }

  // Addresses

  scriptKind(account: number): ScriptKind {
    if (account === Account.devFund || account === Account.apps) return "p2sh";
    const percent = hash(this.addressKey, account, 5) % 100;
    const shared = account < Account.operator ? 85 : account < Account.operator + this.world.config.operators ? 22 : 4;
    return percent < shared ? "p2sh" : "p2pkh";
  }

  address(account: number): string {
    if (account === Account.devFund) return DEV_FUND_ADDRESS;
    if (account === Account.apps) return APP_ADDRESS;
    let address = this.addresses.get(account);
    if (!address) {
      const kind = this.scriptKind(account) === "p2sh" ? "p2sh" : "p2pkh";
      address = encodeAddress(kind, hexToBytes(this.accountHash(account)));
      this.addresses.set(account, address);
    }
    return address;
  }

  private accountHash(account: number): string {
    const [a, b] = scramble(this.addressKey, account, 0);
    return hex32(a) + hex32(b) + [0, 1, 2].map((i) => hex32(hash(this.addressKey ^ a, b, i))).join("");
  }

  parseAddress(address: string): number | null {
    if (address === DEV_FUND_ADDRESS) return Account.devFund;
    if (address === APP_ADDRESS) return Account.apps;
    const bytes = decodeAddress(address);
    if (!bytes) return null;
    const view = new DataView(bytes.buffer);
    const [account] = unscramble(this.addressKey, view.getUint32(0), view.getUint32(4));
    return account < this.world.accountCount && this.address(account) === address ? account : null;
  }
}
