import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from "@tanstack/react-router";
import { parseAppsSearch } from "@/features/apps/search";
import { parseMapSearch } from "@/features/constellation/search";
import { NotFound } from "@/features/NotFound";
import { parseNodesSearch } from "@/features/nodes/search";
import { PageError } from "@/features/PageError";
import { PageLoading } from "./PageLoading";
import { Shell } from "./Shell";

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });

/**
 * A page whose code is loaded when somebody first goes there. An update of the site takes away the files of the version
 * that is still open in a tab. The router then loads the page anew, once, which brings the new version. It notices by
 * the browser's words for a missing script, so a missing stylesheet, which Vite reports in its own, has to use them too.
 */
const page: typeof lazyRouteComponent = (load, name) =>
  lazyRouteComponent(
    () =>
      load().catch((error: unknown) => {
        if (!(error instanceof Error && error.message.startsWith("Unable to preload CSS"))) throw error;
        throw new Error(`Failed to fetch dynamically imported module: ${error.message}`, { cause: error });
      }),
    name,
  );

const routes = [
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: page(() => import("@/features/pulse/Pulse"), "Pulse"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/blocks",
    component: page(() => import("@/features/blocks/Blocks"), "Blocks"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/block/$id",
    component: page(() => import("@/features/block/BlockPage"), "BlockPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tx/$txid",
    component: page(() => import("@/features/tx/TxPage"), "TxPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/address/$address",
    component: page(() => import("@/features/address/AddressPage"), "AddressPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/cloud",
    component: page(() => import("@/features/cloud/CloudPage"), "CloudPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps",
    validateSearch: parseAppsSearch,
    component: page(() => import("@/features/apps/AppsPage"), "AppsPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps/$name",
    component: page(() => import("@/features/apps/AppPage"), "AppPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/constellation",
    validateSearch: parseMapSearch,
    component: page(() => import("@/features/constellation/ConstellationPage"), "ConstellationPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/constellation/$address",
    validateSearch: parseMapSearch,
    component: page(() => import("@/features/constellation/ConstellationPage"), "ConstellationPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/nodes",
    validateSearch: parseNodesSearch,
    component: page(() => import("@/features/nodes/NodesPage"), "NodesPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/node/$collateral",
    component: page(() => import("@/features/node/NodePage"), "NodePage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/rich-list",
    component: page(() => import("@/features/richlist/RichListPage"), "RichListPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/observatory",
    component: page(() => import("@/features/observatory/Observatory"), "Observatory"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/supply",
    component: page(() => import("@/features/supply/SupplyPage"), "SupplyPage"),
  }),
];

export const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  defaultPreload: "intent",
  defaultViewTransition: true,
  defaultPendingComponent: PageLoading,
  defaultErrorComponent: PageError,
  defaultPendingMs: 250,
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
