import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { GlobeQuality } from "@/globe/types";

export type MotionSetting = "system" | "reduced" | "full";

interface Settings {
  motion: MotionSetting;
  globeQuality: GlobeQuality;
  setMotion: (motion: MotionSetting) => void;
  setGlobeQuality: (quality: GlobeQuality) => void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      motion: "system",
      globeQuality: "auto",
      setMotion: (motion) => set({ motion }),
      setGlobeQuality: (globeQuality) => set({ globeQuality }),
    }),
    { name: "flux-explorer:settings" },
  ),
);
