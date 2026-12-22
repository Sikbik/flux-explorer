/**
 * A small made-up network for the harness. Transactions are generated once, globally, and every
 * address's history is derived from them, so both sides of a payment agree, as they do on a chain.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS, TIER_INFO } from "@/chain/protocol";
import { entry } from "@/constellation/entry";
import type { AddressTx, NodeEntry, RichEntry, Tier, TxKind } from "@/data/contract";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const FLUX = 100_000_000n;

function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  return out;
}

/** A valid t1 or t3 address made from a name, so page checks accept it. */
export function fakeAddress(name: string, script = false): string {
  const digest = sha256(new TextEncoder().encode(name)).subarray(0, 20);
  const payload = Uint8Array.from([0x1c, script ? 0xbd : 0xb8, ...digest]);
  const check = sha256(sha256(payload)).subarray(0, 4);
  return base58(Uint8Array.from([...payload, ...check]));
}

const hex = (name: string) =>
  [...sha256(new TextEncoder().encode(name))].map((b) => b.toString(16).padStart(2, "0")).join("");

interface Tx {
  txid: string;
  height: number;
  time: number;
  kind: TxKind;
  inputs: { address: string; value: bigint }[];
  outputs: { address: string; value: bigint }[];
}

export interface Network {
  now: number;
  height: number;
  exchange: string;
  operator: string;
  trader: string;
  quiet: string;
  nodes: NodeEntry[];
  history: (address: string) => AddressTx[];
  balance: (address: string) => { balance: bigint; received: bigint; sent: bigint };
  rich: RichEntry[];
}

const DAY = 86_400;

export function makeNetwork(now: number): Network {
  let state = 20_261_222;
  // mulberry32
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  /** Log-normal, so there are many small payments and a few very large ones. */
  const amount = (median: number, spread = 1.1) => {
    const normal = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return BigInt(Math.max(1, Math.round(median * Math.exp(normal * spread) * 1000))) * (FLUX / 1000n);
  };
  const height = 3_233_991;
  const txs: Tx[] = [];
  let serial = 0;
  const send = (from: string, to: [string, bigint][], age: number, kind: TxKind = "transfer") => {
    const time = Math.round(now - age);
    const sum = to.reduce((a, [, v]) => a + v, 0n);
    txs.push({
      txid: hex(`tx${serial++}`),
      height: height - Math.round(age / 30),
      time,
      kind,
      inputs: from ? [{ address: from, value: sum + 10_000n }] : [],
      outputs: to.map(([address, value]) => ({ address, value })),
    });
  };
  const year = 420 * DAY;
  /** Activity comes in waves. */
  const moment = () => {
    for (;;) {
      const age = random() ** 1.25 * year;
      const wave = 0.35 + 0.65 * Math.max(0, Math.sin(age / (17 * DAY)) * Math.cos(age / (41 * DAY) + 1)) ** 0.7;
      if (random() < wave) return age;
    }
  };

  const users = Array.from({ length: 420 }, (_, i) => fakeAddress(`user ${i}`, i % 9 === 0));
  const exchange = fakeAddress("exchange hot");
  const cold = fakeAddress("exchange cold", true);
  const second = fakeAddress("exchange two");
  const operators = Array.from({ length: 16 }, (_, i) => fakeAddress(`operator ${i}`));
  const builders = Array.from({ length: 11 }, (_, i) => fakeAddress(`builder ${i}`));
  const trader = fakeAddress("trader");
  const app = APP_PAYMENT_ADDRESSES.at(-1)!.address;

  for (let i = 0; i < 330; i++) send(pick(users), [[exchange, amount(420)]], moment());
  for (let i = 0; i < 190; i++) {
    const batch = random() < 0.24 ? 2 + Math.floor(random() * 6) : 1;
    send(
      exchange,
      Array.from({ length: batch }, () => [pick(users), amount(310)] as [string, bigint]),
      moment(),
    );
  }
  for (let i = 0; i < 16; i++) send(exchange, [[cold, amount(42_000, 0.5)]], moment());
  for (let i = 0; i < 6; i++) send(cold, [[exchange, amount(30_000, 0.4)]], moment());
  for (let i = 0; i < 22; i++)
    send(random() < 0.5 ? exchange : second, [[random() < 0.5 ? second : trader, amount(5200, 0.8)]], moment());

  const fleets = operators.map((_, i): Record<Tier, number> => {
    if (i === 0) return { cumulus: 61, nimbus: 14, stratus: 6 };
    return { cumulus: Math.floor(random() * 9), nimbus: Math.floor(random() * 4), stratus: random() < 0.4 ? 1 : 0 };
  });
  const nodes: NodeEntry[] = [];
  operators.forEach((address, i) => {
    for (const tier of ["cumulus", "nimbus", "stratus"] as const) {
      for (let k = 0; k < fleets[i]![tier]; k++) {
        const id = `${hex(`node ${i} ${tier} ${k}`)}:0`;
        nodes.push({
          collateral: id,
          tier,
          ip: `203.0.113.${nodes.length % 250}`,
          address,
          pubkey: "",
          amount: String(TIER_INFO[tier].collateral),
          added: height - 90_000,
          confirmed: height - 89_990,
          lastConfirmed: height - 200,
          lastPaid: height - 900,
          rank: nodes.length,
        });
      }
    }
    const paid = i === 0 ? 240 : 14 + Math.floor(random() * 26);
    for (let k = 0; k < paid; k++) {
      const tier = pick((["cumulus", "nimbus", "stratus"] as const).filter((t) => fleets[i]![t] > 0).concat("cumulus"));
      const reward = { cumulus: 1n, nimbus: 3n, stratus: 9n }[tier];
      send("", [[address, reward * FLUX]], (k / paid) * year * 0.8 + random() * DAY, "coinbase");
    }
    // Operators sweep their rewards now and then, mostly to an exchange.
    for (let k = 0; k < 4 + Math.floor(random() * 9); k++) {
      send(address, [[random() < 0.7 ? exchange : random() < 0.5 ? second : pick(users), amount(240, 0.7)]], moment());
    }
    if (random() < 0.7) send(pick([exchange, second, ...users]), [[address, amount(1500, 0.6)]], moment());
  });

  builders.forEach((address, i) => {
    for (let k = 0; k < 3 + Math.floor(random() * 18); k++) send(address, [[app, amount(6, 1)]], moment(), "app");
    send(i % 3 ? exchange : DEV_FUND_ADDRESS, [[address, amount(i % 3 ? 160 : 9000, 0.5)]], moment());
  });
  for (let i = 0; i < 26; i++) send("", [[DEV_FUND_ADDRESS, FLUX / 2n]], i * 13 * DAY, "coinbase");
  for (let i = 0; i < 12; i++)
    send(DEV_FUND_ADDRESS, [[pick([exchange, second, trader, ...builders]), amount(14_000, 0.6)]], moment());
  for (let i = 0; i < 9; i++) send(app, [[DEV_FUND_ADDRESS, amount(900, 0.4)]], moment());

  // The trader deals with a circle of its own that also deals among itself.
  const circle = users.slice(0, 26);
  for (let i = 0; i < 74; i++) {
    const other = pick(circle);
    const out = random() < 0.46;
    send(out ? trader : other, [[out ? other : trader, amount(130, 1.5)]], moment());
  }
  for (let i = 0; i < 60; i++) {
    const a = pick(circle);
    const b = pick(circle);
    if (a !== b) send(a, [[b, amount(60)]], moment());
  }
  send(trader, [], 50 * DAY, "transfer");
  txs.push({
    txid: hex("shield in"),
    height: height - 90_000,
    time: now - 31 * DAY,
    kind: "shielded",
    inputs: [{ address: trader, value: 900n * FLUX }],
    outputs: [],
  });
  txs.push({
    txid: hex("shield out"),
    height: height - 40_000,
    time: now - 14 * DAY,
    kind: "shielded",
    inputs: [],
    outputs: [{ address: trader, value: 350n * FLUX }],
  });
  for (let i = 0; i < 500; i++) {
    const a = pick(users);
    const b = pick(users);
    if (a !== b) send(a, [[b, amount(45)]], moment());
  }

  txs.sort((a, b) => b.time - a.time);
  const books = new Map<string, AddressTx[]>();
  const sums = new Map<string, { received: bigint; sent: bigint }>();
  for (const tx of txs) {
    const parties = new Set([...tx.inputs, ...tx.outputs].map((p) => p.address));
    for (const address of parties) {
      const total = (list: Tx["inputs"]) => list.reduce((a, p) => (p.address === address ? a + p.value : a), 0n);
      const delta = total(tx.outputs) - total(tx.inputs);
      const others = [...new Set((delta < 0n ? tx.outputs : tx.inputs).map((p) => p.address))].filter(
        (a) => a !== address,
      );
      entry(books, address, () => [] as AddressTx[]).push({
        txid: tx.txid,
        height: tx.height,
        time: tx.time,
        kind: tx.kind,
        delta: String(delta),
        counterparties: others.slice(0, 4),
      });
      const sum = sums.get(address) ?? { received: 0n, sent: 0n };
      if (delta > 0n) sum.received += delta;
      else sum.sent -= delta;
      sums.set(address, sum);
    }
  }
  const balance = (address: string) => {
    const { received, sent } = sums.get(address) ?? { received: 0n, sent: 0n };
    // Money from before the harness's time window covers any shortfall.
    const opening = sent > received ? sent - received + 1200n * FLUX : 0n;
    return { balance: opening + received - sent, received: received + opening, sent };
  };
  const rich = [...books.keys()]
    .map((address) => ({ address, value: balance(address).balance }))
    .sort((a, b) => (b.value > a.value ? 1 : -1))
    .slice(0, 100)
    .map(({ address, value }, i) => ({
      rank: i + 1,
      address,
      balance: String(value),
      txCount: books.get(address)!.length,
    }));

  return {
    now,
    height,
    exchange,
    operator: operators[0]!,
    trader,
    quiet: fakeAddress("nobody"),
    nodes,
    history: (address) => books.get(address) ?? [],
    balance,
    rich,
  };
}
