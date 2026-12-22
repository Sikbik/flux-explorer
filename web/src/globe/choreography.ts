/**
 * What a block looks like. Turns one block into marks scheduled on the engine clock:
 *
 *   0.0 s  the producer flares: a beam, hexagonal rings, and a shockwave that runs over the land
 *   0.6 s  three payouts leave it, a beat apart: cumulus, nimbus, stratus
 *   ~2 s   each lands with a pulse sized by its tier
 *
 * Confirming nodes light up as the shockwave passes them, so the ripple is made of real check-ins.
 */
import type { Color } from "three/webgpu";
import type { Vec3 } from "./lattice";
import type { EffectsLayer } from "./layers/effects";
import type { NodeLayer } from "./layers/nodes";
import type { Palette } from "./palette";
import type { Layout } from "./sites";
import type { GlobeBlockEvent } from "./types";

/** The shockwave: how far it runs (radians), and how fast it starts out. */
export const WAVE_REACH = 1.5;
export const WAVE_PACE = 0.92;
export const WAVE_LIFE = 3.4;

export const waveFront = (age: number) => WAVE_REACH * (1 - Math.exp(-WAVE_PACE * Math.max(0, age)));
/** When the wave reaches a point this far from its origin. */
export const waveArrival = (angle: number) =>
  angle < WAVE_REACH * 0.92 ? -Math.log(1 - angle / WAVE_REACH) / WAVE_PACE : 2.75;

export interface Wave {
  origin: Vec3;
  at: number;
  strength: number;
}

export interface Stage {
  layout: Layout;
  nodes: NodeLayer;
  effects: EffectsLayer;
  palette: Palette;
  startWave(wave: Wave): void;
}

const PAYOUT = {
  cumulus: { weight: 0.86, ring: 0.045, glint: 19, beam: 0.045, leave: 0.55 },
  nimbus: { weight: 1.0, ring: 0.06, glint: 25, beam: 0.075, leave: 0.72 },
  stratus: { weight: 1.28, ring: 0.092, glint: 38, beam: 0.15, leave: 0.89 },
} as const;

const TIER_COLORS = ["cumulus", "nimbus", "stratus"] as const;

const angle = (a: Vec3, b: Vec3) => {
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
  return Math.acos(Math.min(1, Math.max(-1, d)));
};

/** Schedules a block from engine time `now` on. Returns when its last mark is over. */
export function playBlock(stage: Stage, event: GlobeBlockEvent, now: number, still: boolean): number {
  const { layout, nodes, effects, palette, startWave } = stage;
  const place = (id: string | undefined): { index: number; at: Vec3; turn: number; color: Color } | null => {
    const index = id === undefined ? undefined : layout.index.get(id);
    if (index === undefined) return null;
    const p = layout.position;
    return {
      index,
      at: [p[index * 3]!, p[index * 3 + 1]!, p[index * 3 + 2]!],
      turn: layout.turn[index]!,
      color: palette[TIER_COLORS[layout.tier[index]! as 0 | 1 | 2]],
    };
  };

  const producer = place(event.producer);
  let end = now;
  const until = (t: number) => {
    end = Math.max(end, t);
  };

  if (still) {
    // No motion: the same places light up together, hold and fade.
    const mark = (at: Vec3, color: Color, turn: number, radius: number, strength: number) => {
      effects.ring({ at, start: now, duration: 3.2, color, strength, radius: [radius, radius], hex: true, turn });
    };
    if (producer) {
      nodes.spark(producer.index, now, 1, 1.6);
      mark(producer.at, palette.blue200, producer.turn, 0.07, 1);
      until(now + 3.2);
    }
    for (const { id, tier } of event.payees) {
      const payee = place(id);
      if (!payee) continue;
      nodes.spark(payee.index, now, 1, 1.6);
      mark(payee.at, palette[tier], payee.turn, PAYOUT[tier].ring * 0.9, 1);
      if (producer && payee.index !== producer.index) {
        const a = angle(producer.at, payee.at);
        effects.arc({
          from: producer.at,
          to: payee.at,
          color: palette[tier],
          at: now,
          duration: 1.6,
          lift: liftFor(a),
          weight: PAYOUT[tier].weight,
          linger: 1.6,
        });
      }
      until(now + 3.4);
    }
    for (const id of [...event.confirms, ...event.starts]) {
      const node = place(id);
      if (node) nodes.spark(node.index, now, 0.7, 1.4);
    }
    nodes.flush();
    return Math.max(end, now + 2.5);
  }

  const white = palette.blue200;
  if (producer) {
    const { at, turn } = producer;
    nodes.spark(producer.index, now, 2.2, 1.1);
    startWave({ origin: normalized(at), at: now + 0.06, strength: 1 });
    effects.glint({ at, start: now, duration: 1.7, color: white, strength: 1.15, size: 92 });
    effects.beam({ at, start: now, duration: 2.3, color: white, strength: 1.1, height: 0.44, width: 2.8, embers: 1 });
    effects.ring({
      at,
      start: now,
      duration: 1.25,
      color: white,
      strength: 1.1,
      radius: [0.004, 0.085],
      hex: true,
      turn,
    });
    effects.ring({
      at,
      start: now + 0.16,
      duration: 1.7,
      color: palette.blue400,
      strength: 0.9,
      radius: [0.004, 0.15],
      hex: true,
      turn,
    });
    until(now + WAVE_LIFE);
  }

  for (const { id, tier } of event.payees) {
    const payee = place(id);
    if (!payee) continue;
    const look = PAYOUT[tier];
    const color = palette[tier];
    const leave = now + (producer ? look.leave : look.leave * 0.4);
    let land = leave;
    if (producer && payee.index !== producer.index) {
      const a = angle(producer.at, payee.at);
      const duration = 0.95 + 0.62 * Math.sqrt(a) + 0.1 * a;
      land = leave + duration;
      effects.arc({
        from: producer.at,
        to: payee.at,
        color,
        at: leave,
        duration,
        lift: liftFor(a),
        weight: look.weight,
        linger: 1.9,
      });
    }
    const hit = land - 0.05;
    const big = tier === "stratus";
    nodes.spark(payee.index, hit, big ? 2.4 : 1.7, big ? 1.7 : 1.2);
    effects.glint({ at: payee.at, start: hit, duration: 1.3, color, strength: 1.1, size: look.glint * 1.7 });
    effects.ring({
      at: payee.at,
      start: hit,
      duration: 1.25,
      color,
      strength: 1.15,
      radius: [0.004, look.ring],
      hex: true,
      turn: payee.turn,
    });
    if (tier !== "cumulus") {
      effects.ring({
        at: payee.at,
        start: hit + 0.17,
        duration: 1.5,
        color,
        strength: big ? 0.95 : 0.6,
        radius: [0.004, look.ring * 1.5],
        hex: true,
        turn: payee.turn,
      });
    }
    effects.beam({
      at: payee.at,
      start: hit,
      duration: big ? 1.7 : 1.2,
      color,
      strength: big ? 1 : 0.8,
      height: look.beam,
      width: big ? 2 : 1.4,
      embers: big ? 0.85 : 0.35,
    });
    until(hit + 2.4);
  }

  const arrival = (at: Vec3, n: number) =>
    producer ? now + 0.1 + waveArrival(angle(producer.at, at)) : now + 0.15 + (n % 12) * 0.09;

  // Every check-in lights its node; the first few dozen also throw a short spark upwards.
  event.confirms.forEach((id, n) => {
    const node = place(id);
    if (!node) return;
    const at = arrival(node.at, n);
    nodes.spark(node.index, at, 1.05, 0.75);
    if (n < 40) {
      effects.beam({
        at: node.at,
        start: at,
        duration: 0.95,
        color: node.color,
        strength: 0.62,
        height: 0.03,
        width: 0.9,
        embers: 0,
      });
    }
    until(at + 1.6);
  });

  // A node that starts draws light in, then ignites.
  event.starts.slice(0, 16).forEach((id, n) => {
    const node = place(id);
    if (!node) return;
    const at = arrival(node.at, n) + 0.25;
    effects.ring({
      at: node.at,
      start: at - 0.05,
      duration: 0.75,
      color: white,
      strength: 0.9,
      radius: [0.075, 0.006],
      hex: true,
      turn: node.turn,
    });
    nodes.spark(node.index, at + 0.5, 2.2, 2.6);
    effects.glint({ at: node.at, start: at + 0.48, duration: 1.4, color: node.color, strength: 1.1, size: 42 });
    effects.beam({
      at: node.at,
      start: at + 0.48,
      duration: 1.9,
      color: node.color,
      strength: 0.95,
      height: 0.13,
      width: 1.6,
      embers: 1,
    });
    until(at + 2.6);
  });

  nodes.flush();
  return end;
}

/** Short hops stay low; long ones climb clear of the limb. */
const liftFor = (a: number) => 0.03 + 0.4 * (a / Math.PI) ** 0.75 + 0.12 * (a / Math.PI) ** 3;

function normalized(p: Vec3): Vec3 {
  const l = Math.hypot(...p);
  return [p[0] / l, p[1] / l, p[2] / l];
}
