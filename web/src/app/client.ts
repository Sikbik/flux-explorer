/** The cache behind every page, and when it asks again. */
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import { SourceError } from "@/data/contract";

/** A list read further than this many pages takes too many requests to read again. */
const DEEP = 3;

export const createClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failures, error) => !(error instanceof SourceError && error.kind !== "unavailable") && failures < 2,
        // Nothing is asked for while the tab is in the background, so what is on the page has aged when it comes back.
        refetchOnWindowFocus: (query) => {
          const { pages = [] } = (query.state.data ?? {}) as Partial<InfiniteData<unknown>>;
          return pages.length <= DEEP;
        },
      },
    },
  });
