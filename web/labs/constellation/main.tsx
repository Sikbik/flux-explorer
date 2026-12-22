/**
 * The full page in a bare shell with the same header height as the app. Start points for testing:
 * #/constellation, or press one of the links in the header.
 */
import "@/design/fonts";
import "@/design/base.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SourceProvider } from "@/app/source";
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS } from "@/chain/protocol";
import { ConstellationPage } from "@/features/constellation/ConstellationPage";
import { ConstellationPreview } from "@/features/constellation/ConstellationPreview";
import { finishIndex, network } from "./source";

const names: Record<string, string> = {
  exchange: network.exchange,
  operator: network.operator,
  trader: network.trader,
  "dev fund": DEV_FUND_ADDRESS,
  apps: APP_PAYMENT_ADDRESSES.at(-1)!.address,
  unused: network.quiet,
};

function Shell() {
  return (
    <>
      <div className="backdrop" aria-hidden="true" />
      <header style={{ height: "var(--header-h)", display: "flex", gap: 18, alignItems: "center", padding: "0 24px" }}>
        <strong>Harness</strong>
        <Link to="/constellation">start</Link>
        {Object.entries(names).map(([name, address]) => (
          <Link key={name} to="/constellation/$address" params={{ address }}>
            {name}
          </Link>
        ))}
      </header>
      <main>
        <Outlet />
      </main>
    </>
  );
}

function AddressStub() {
  const { address } = useParams({ strict: false });
  return (
    <div style={{ maxWidth: 1100, margin: "40px auto", padding: "0 24px" }}>
      <h1>Address</h1>
      <p className="mono">{address}</p>
      <ConstellationPreview address={address!} />
    </div>
  );
}

const root = createRootRoute({ component: Shell });
const route = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => root, path, component });
const router = createRouter({
  routeTree: root.addChildren([
    route("/", ConstellationPage),
    route("/constellation", ConstellationPage),
    route("/constellation/$address", ConstellationPage),
    route("/address/$address", AddressStub),
    route("/tx/$txid", () => <p>transaction</p>),
  ]),
  history: createHashHistory(),
});

const queries = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <SourceProvider>
        <RouterProvider router={router as never} />
      </SourceProvider>
    </QueryClientProvider>
  </StrictMode>,
);
Object.assign(window, { names, queries, finishIndex });
