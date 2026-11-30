import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Link, Outlet, RouterProvider, createRootRoute, createRoute, createRouter,
} from '@tanstack/react-router';
import { useLiveUpdates } from './lib/live';
import { InboxPage } from './routes/inbox';
import { RepositoriesPage } from './routes/repositories';
import { SettingsPage } from './routes/settings';
import { SetupPage } from './routes/setup';
import { TABS, WorktreePage, type Tab } from './routes/worktree';
import { WorkItemDetailPage, WorkItemsPage } from './routes/work-items';
import './index.css';

const queryClient = new QueryClient();

const navLink = 'rounded-[var(--radius)] px-3 py-1.5 text-sm hover:bg-muted';

function Root() {
  useLiveUpdates();
  return (
    <>
      <header className="border-b border-border">
        <nav aria-label="Main" className="mx-auto flex max-w-4xl items-center gap-1 px-4 py-2">
          <span className="mr-3 font-semibold">AI Workplace</span>
          <Link to="/" className={navLink} activeProps={{ className: 'bg-muted font-medium' }} activeOptions={{ exact: true }}>Work Items</Link>
          <Link to="/inbox" className={navLink} activeProps={{ className: 'bg-muted font-medium' }}>Inbox</Link>
          <Link to="/repositories" className={navLink} activeProps={{ className: 'bg-muted font-medium' }}>Repositories</Link>
          <Link to="/settings" className={navLink} activeProps={{ className: 'bg-muted font-medium' }}>Settings</Link>
          <Link to="/setup" className={navLink} activeProps={{ className: 'bg-muted font-medium' }}>Setup</Link>
        </nav>
      </header>
      <main className="mx-auto max-w-4xl p-4 sm:p-8">
        <Outlet />
      </main>
    </>
  );
}

const rootRoute = createRootRoute({ component: Root });
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: WorkItemsPage });
const detailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/work-items/$id',
  component: function Detail() {
    const { id } = detailRoute.useParams();
    return <WorkItemDetailPage key={id} id={id} />;
  },
});
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: '/inbox', component: InboxPage });
const reposRoute = createRoute({ getParentRoute: () => rootRoute, path: '/repositories', component: RepositoriesPage });
const worktreeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/links/$id',
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } => ({ tab: TABS.find((t) => t === s.tab) }),
  component: function Worktree() {
    const { id } = worktreeRoute.useParams();
    const { tab } = worktreeRoute.useSearch();
    return <WorktreePage key={`${id}-${tab ?? ''}`} id={Number(id)} initialTab={tab} />;
  },
});
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage });
const setupRoute = createRoute({ getParentRoute: () => rootRoute, path: '/setup', component: SetupPage });
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, detailRoute, worktreeRoute, inboxRoute, reposRoute, settingsRoute, setupRoute]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
