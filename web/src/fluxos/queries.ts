/** Cached FluxOS reads. The figures change slowly, so they are refetched every ten minutes at most. */
import { useQuery } from "@tanstack/react-query";
import { fetchApp, fetchAppInstances, fetchAppMessages, fetchApps, fetchCapacity, fetchInstances } from "./api";

const TEN_MINUTES = 10 * 60_000;

export const useCapacity = (enabled = true) =>
  useQuery({
    queryKey: ["fluxos", "capacity"],
    queryFn: ({ signal }) => fetchCapacity(signal),
    staleTime: TEN_MINUTES,
    // It has asked three times by then, and does so again a minute later.
    retry: false,
    refetchInterval: ({ state }) => (state.status === "error" ? 60_000 : false),
    enabled,
  });

export const useApps = (enabled = true) =>
  useQuery({
    queryKey: ["fluxos", "apps"],
    queryFn: ({ signal }) => fetchApps(signal),
    staleTime: TEN_MINUTES,
    retry: 1,
    enabled,
  });

const FIVE_MINUTES = 5 * 60_000;

/** Where every app runs. Instances come and go, so it is read again more often than the specifications. */
export const useInstances = (enabled = true) =>
  useQuery({
    queryKey: ["fluxos", "instances"],
    queryFn: ({ signal }) => fetchInstances(signal),
    staleTime: FIVE_MINUTES,
    refetchInterval: FIVE_MINUTES,
    retry: 1,
    enabled,
  });

export const useApp = (name: string) =>
  useQuery({
    queryKey: ["fluxos", "app", name],
    queryFn: ({ signal }) => fetchApp(name, signal),
    staleTime: TEN_MINUTES,
    retry: 1,
  });

export const useAppInstances = (name: string) =>
  useQuery({
    queryKey: ["fluxos", "app-instances", name],
    queryFn: ({ signal }) => fetchAppInstances(name, signal),
    staleTime: FIVE_MINUTES,
    retry: 1,
  });

export const useAppMessages = (name: string) =>
  useQuery({
    queryKey: ["fluxos", "app-messages", name],
    queryFn: ({ signal }) => fetchAppMessages(name, signal),
    staleTime: TEN_MINUTES,
    retry: 1,
  });
