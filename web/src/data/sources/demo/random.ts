/**
 * Deterministic randomness. Only integer arithmetic and plain float operations are used, never functions
 * such as Math.pow or Math.sin, whose last digit may differ between browsers: the same seed gives the
 * same network everywhere.
 */

/** Scrambles 32 bits; every input has its own output. */
export function mix(x: number): number {
  let v = x ^ (x >>> 16);
  v = Math.imul(v, 0x21f0aaad);
  v ^= v >>> 15;
  v = Math.imul(v, 0x735a2d97);
  return (v ^ (v >>> 15)) >>> 0;
}

/** 32 bits that depend on all arguments. */
export const hash = (a: number, b: number, c = 0): number =>
  mix(mix(mix(a ^ 0x9e3779b9) + Math.imul(b, 0x85ebca6b)) + Math.imul(c, 0xc2b2ae35));

/** Choices with their odds, prepared for `Random.pick`. */
export type Odds = readonly number[];

/** Running totals of the weights; the last one is their sum. */
export function odds(weights: readonly number[]): Odds {
  let total = 0;
  return weights.map((weight) => {
    total += weight;
    return total;
  });
}

/** A stream of random numbers from a starting point. */
export class Random {
  constructor(private state = 0) {}

  restart(state: number): void {
    this.state = state;
  }

  /** 32 random bits */
  bits(): number {
    this.state = (this.state + 0x9e3779b9) | 0;
    return mix(this.state);
  }

  /** at least 0, below 1 */
  unit(): number {
    return this.bits() / 0x1_0000_0000;
  }

  /** whole number from 0 up to, not including, `n` */
  below(n: number): number {
    return Math.floor(this.unit() * n);
  }

  /** the index of one of the choices, in proportion to its weight */
  pick(choices: Odds): number {
    const last = choices.length - 1;
    const at = this.unit() * choices[last]!;
    for (let i = 0; i < last; i++) if (at < choices[i]!) return i;
    return last;
  }
}

const ROUNDS = 4;

/** A reversible shuffle of 64 bits, so an ID can look random and still say what it stands for. */
export function scramble(key: number, high: number, low: number): [number, number] {
  let l = high >>> 0;
  let r = low >>> 0;
  for (let round = 0; round < ROUNDS; round++) [l, r] = [r, (l ^ hash(key, r, round)) >>> 0];
  return [l, r];
}

export function unscramble(key: number, high: number, low: number): [number, number] {
  let l = high >>> 0;
  let r = low >>> 0;
  for (let round = ROUNDS - 1; round >= 0; round--) [l, r] = [(r ^ hash(key, l, round)) >>> 0, l];
  return [l, r];
}

export const hex32 = (value: number): string => (value >>> 0).toString(16).padStart(8, "0");

/** 64 hex digits that carry two numbers in their first half. */
export function encodeId(key: number, high: number, low: number): string {
  const [a, b] = scramble(key, high, low);
  let id = hex32(a) + hex32(b);
  for (let i = 0; i < 6; i++) id += hex32(hash(key ^ a, b, i));
  return id;
}

/** The two numbers inside an ID, or null when it was not made with this key. */
export function decodeId(key: number, id: string): [number, number] | null {
  if (!/^[0-9a-f]{64}$/.test(id)) return null;
  const [high, low] = unscramble(key, Number.parseInt(id.slice(0, 8), 16), Number.parseInt(id.slice(8, 16), 16));
  return encodeId(key, high, low) === id ? [high, low] : null;
}
