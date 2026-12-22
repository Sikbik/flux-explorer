import "@/design/fonts";
import "@/design/base.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SourceError } from "@/data/contract";
import { LiveBridge } from "./live";
import { router } from "./router";
import { SourceProvider } from "./source";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failures, error) => !(error instanceof SourceError && error.kind !== "unavailable") && failures < 2,
      refetchOnWindowFocus: false,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SourceProvider>
        <LiveBridge />
        <RouterProvider router={router} />
      </SourceProvider>
    </QueryClientProvider>
  </StrictMode>,
);
