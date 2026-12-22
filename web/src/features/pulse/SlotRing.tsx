import type { ReactNode } from "react";
import { BLOCK_SECONDS } from "@/chain/protocol";
import { useNow } from "@/lib/time";
import s from "./pulse.module.css";

const R = 26;
const C = 2 * Math.PI * R;

/** Counts down the current 30 second slot. */
const SECONDS = Array.from({ length: BLOCK_SECONDS }, (_, i) => i);

/** `children` are what else there is to say about the slot, kept beside the ring. */
export function SlotRing({ lastBlockTime, children }: { lastBlockTime: number; children?: ReactNode }) {
  const now = useNow();
  const age = Math.max(0, now - lastBlockTime);
  const late = age > BLOCK_SECONDS + 5;
  const left = Math.max(0, BLOCK_SECONDS - age);
  const progress = Math.min(1, age / BLOCK_SECONDS);

  return (
    <div className={s.slot}>
      <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r={R} className={s.slotTrack} />
        {SECONDS.map((i) => (
          <line
            key={i}
            x1="32"
            y1="1.5"
            x2="32"
            y2="4"
            transform={`rotate(${(i * 360) / BLOCK_SECONDS} 32 32)`}
            className={i < age ? s.tickOn : s.tickOff}
          />
        ))}
        <circle
          cx="32"
          cy="32"
          r={R}
          className={late ? s.slotProgressLate : s.slotProgress}
          strokeDasharray={C}
          strokeDashoffset={C * (1 - progress)}
          transform="rotate(-90 32 32)"
        />
        <text x="32" y="33" className={s.slotText}>
          {late ? "…" : left}
        </text>
      </svg>
      <div className={s.slotAside}>
        <span className={s.slotLabel}>
          {late ? "Waiting for the next block" : left === 0 ? "Next block due now" : `Next block in about ${left} s`}
        </span>
        {children}
      </div>
    </div>
  );
}
