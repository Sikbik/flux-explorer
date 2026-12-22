import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { GlobeQuality } from "@/globe/types";

export type MotionSetting = "system" | "reduced" | "full";

interface Settings {
  motion: MotionSetting;
  globeQuality: GlobeQuality;
  /** sections put away, by name */
  folded: Record<string, boolean>;
  setMotion: (motion: MotionSetting) => void;
  setGlobeQuality: (quality: GlobeQuality) => void;
  setFolded: (section: string, folded: boolean) => void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      motion: "system",
      globeQuality: "auto",
      folded: {},
      setMotion: (motion) => set({ motion }),
      setGlobeQuality: (globeQuality) => set({ globeQuality }),
      setFolded: (section, folded) => set((state) => ({ folded: { ...state.folded, [section]: folded } })),
    }),
    { name: "flux-explorer:settings" },
  ),
);
