/** What went between two addresses, the newest first, a page at a time. */
import { useInfiniteQuery } from "@tanstack/react-query";
import { useSource } from "@/app/source";

export function usePairHistory(address: string, other: string) {
  const source = useSource();
  return useInfiniteQuery({
    queryKey: [source.id, "pair", address, other],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => source.addressTxsWith(address, other, { cursor: pageParam, limit: 25 }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 60_000,
  });
}
