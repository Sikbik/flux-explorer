import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from "@tanstack/react-router";
import { parseAppsSearch } from "@/features/apps/search";
import { parseMapSearch } from "@/features/constellation/search";
import { NotFound } from "@/features/NotFound";
import { parseNodesSearch } from "@/features/nodes/search";
import { PageError } from "@/features/PageError";
import { PageLoading } from "./PageLoading";
import { Shell } from "./Shell";

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });

const routes = [
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: lazyRouteComponent(() => import("@/features/pulse/Pulse"), "Pulse"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/blocks",
    component: lazyRouteComponent(() => import("@/features/blocks/Blocks"), "Blocks"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/block/$id",
    component: lazyRouteComponent(() => import("@/features/block/BlockPage"), "BlockPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tx/$txid",
    component: lazyRouteComponent(() => import("@/features/tx/TxPage"), "TxPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/address/$address",
    component: lazyRouteComponent(() => import("@/features/address/AddressPage"), "AddressPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/cloud",
    component: lazyRouteComponent(() => import("@/features/cloud/CloudPage"), "CloudPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps",
    validateSearch: parseAppsSearch,
    component: lazyRouteComponent(() => import("@/features/apps/AppsPage"), "AppsPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps/$name",
    component: lazyRouteComponent(() => import("@/features/apps/AppPage"), "AppPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/constellation",
    validateSearch: parseMapSearch,
    component: lazyRouteComponent(() => import("@/features/constellation/ConstellationPage"), "ConstellationPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/constellation/$address",
    validateSearch: parseMapSearch,
    component: lazyRouteComponent(() => import("@/features/constellation/ConstellationPage"), "ConstellationPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/nodes",
    validateSearch: parseNodesSearch,
    component: lazyRouteComponent(() => import("@/features/nodes/NodesPage"), "NodesPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/node/$collateral",
    component: lazyRouteComponent(() => import("@/features/node/NodePage"), "NodePage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/rich-list",
    component: lazyRouteComponent(() => import("@/features/richlist/RichListPage"), "RichListPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/observatory",
    component: lazyRouteComponent(() => import("@/features/observatory/Observatory"), "Observatory"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/supply",
    component: lazyRouteComponent(() => import("@/features/supply/SupplyPage"), "SupplyPage"),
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
