import { createRootRoute, createRoute, createRouter, Outlet, useLocation } from "@tanstack/react-router";
import { Login } from "./components/login";
import { Sidebar } from "./components/sidebar";
import { TopBar } from "./components/top-bar";
import { UnauthorizedBoundary } from "./components/unauthorized-boundary";
import { useAdminQuery, useLogout } from "./lib/admin";
import { api } from "./lib/api";
import { useCredential } from "./lib/credential";
import { Access } from "./routes/access";
import { MyReviews } from "./routes/my-reviews";
import { Overview } from "./routes/overview";
import { Queue } from "./routes/queue";
import { Reviews } from "./routes/reviews";
import { Spend } from "./routes/spend";
import { Export } from "./routes/export";
import { Projects } from "./routes/projects";

// The login form alone until a credential is stored, then everything behind it. A rejected credential logs out from
// anywhere below the boundary, which is keyed by credential so an error never outlives a login.
function Layout() {
  const { credential } = useCredential();
  if (!credential) return <Login />;
  return <UnauthorizedBoundary key={credential}><Shell /></UnauthorizedBoundary>;
}

// What a credential opens: sidebar and pages for an admin, and for any other signed-in developer the one page of their own
// reviews, whatever the path. The role is live, so a grant or a removal swaps the screen without a new login.
function Shell() {
  const viewer = useAdminQuery(api.sessions.viewer, {});
  const logout = useLogout();
  const pathname = useLocation({ select: (location) => location.pathname });
  if (!viewer) return null;
  if (!viewer.admin) return <><TopBar developer={viewer.developer} onLogout={logout} /><main><MyReviews /></main></>;
  return (
    <div className="flex min-h-svh flex-col md:flex-row">
      <Sidebar onLogout={logout} />
      <main className="min-w-0 flex-1">
        <UnauthorizedBoundary key={pathname}>
          <Outlet />
        </UnauthorizedBoundary>
      </main>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Layout });
const overviewRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Overview });
// `?job=<id>` opens that job's row, as Overview's "Open job" links do.
const queueRoute = createRoute({
  getParentRoute: () => rootRoute, path: "/queue", component: Queue,
  validateSearch: (search: Record<string, unknown>): { job?: string } => (typeof search.job === "string" ? { job: search.job } : {}),
});
// `?window=month` opens the current month, as Overview's month section does; `?q=group/app` fills the search box, as a
// project's "Show reviews" link does.
const reviewsRoute = createRoute({
  getParentRoute: () => rootRoute, path: "/reviews", component: Reviews,
  validateSearch: (search: Record<string, unknown>): { window?: "month"; q?: string } => ({
    ...(search.window === "month" ? { window: "month" as const } : {}), ...(typeof search.q === "string" ? { q: search.q } : {}),
  }),
});
// `?owner=<developer id>` opens the budget owner breakdown with that owner marked, as Overview's "Show budget" links do.
const spendRoute = createRoute({
  getParentRoute: () => rootRoute, path: "/spend", component: Spend,
  validateSearch: (search: Record<string, unknown>): { owner?: string } => (typeof search.owner === "string" ? { owner: search.owner } : {}),
});
// `?path=group/app` selects a project, `?path=new` the connect form; without it the first project shows.
const projectsRoute = createRoute({
  getParentRoute: () => rootRoute, path: "/projects", component: Projects,
  validateSearch: (search: Record<string, unknown>): { path?: string } => (typeof search.path === "string" ? { path: search.path } : {}),
});
const exportRoute = createRoute({ getParentRoute: () => rootRoute, path: "/export", component: Export });
const accessRoute = createRoute({ getParentRoute: () => rootRoute, path: "/access", component: Access });

export const router = createRouter({ routeTree: rootRoute.addChildren([overviewRoute, queueRoute, reviewsRoute, spendRoute, projectsRoute, exportRoute, accessRoute]) });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
