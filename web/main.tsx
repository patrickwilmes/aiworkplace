import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Link, Outlet, useLocation, RouterProvider, createRootRoute, createRoute, createRouter,
} from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CurrentSprintResponse, HealthResponse, SettingsResponse, type CreateQueueResponse } from '@shared/schemas';
import { apiGet } from './lib/api';
import { FeedbackBubble } from './components/feedback';
import { ThemeToggle } from './components/theme-toggle';
import { useKeyboardShortcuts } from './lib/shortcuts';
import { ToastHost } from './components/toasts';
import { useLiveUpdates } from './lib/live';
import { DailyAgendaPage } from './routes/daily-agenda';
import { DashboardPage } from './routes/dashboard';
import { InboxPage } from './routes/inbox';
import { QueueDetailPage, QueuesPage } from './routes/queues';
import { RepositoriesPage } from './routes/repositories';
import { SettingsPage } from './routes/settings';
import { SetupPage } from './routes/setup';
import { TABS, WorktreePage, type Tab } from './routes/worktree';
import { WorkItemDetailPage, WorkItemsPage } from './routes/work-items';
import './index.css';

const queryClient = new QueryClient();

const navLink = 'rounded-[var(--radius)] px-3 py-1.5 text-sm hover:bg-muted';

function ServerBanner() {
  const health = useQuery({ queryKey: ['health'], queryFn: () => apiGet('/api/health', HealthResponse), refetchInterval: 15_000, retry: false });
  if (!health.isError) return null;
  return (
    <p role="alert" className="bg-destructive px-4 py-2 text-center text-sm text-destructive-foreground">
      Cannot reach the AI Workplace server. Is it running? This page will recover on its own once it is.
    </p>
  );
}

function Root() {
  return (
    <ToastHost>
      <Shell />
    </ToastHost>
  );
}

function Shell() {
  const sprint = useQuery({ queryKey: ['sprints', 'current'], queryFn: () => apiGet('/api/sprints/current', CurrentSprintResponse) });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => apiGet('/api/settings', SettingsResponse) });
  useLiveUpdates();
  useKeyboardShortcuts();
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-[var(--radius)] focus:bg-background focus:px-3 focus:py-2 focus:shadow">
        Skip to content
      </a>
      <ServerBanner />
      <header className="border-b border-border">
        <nav aria-label="Main" className="mx-auto flex max-w-4xl flex-wrap items-center gap-1 px-4 py-2">
          <span className="mr-3 font-semibold">AI Workplace</span>
          <Link to="/" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }} activeOptions={{ exact: true }}>Work Items</Link>
          {sprint.data?.enabled && (
            <Link to="/dashboard" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Dashboard</Link>
          )}
          {settings.data?.dailyAgendaEnabled && (
            <Link to="/daily-agenda" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Daily Agenda</Link>
          )}
          <Link to="/inbox" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Inbox</Link>
          <Link to="/queues" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Queues</Link>
          <Link to="/repositories" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Repositories</Link>
          <Link to="/settings" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Settings</Link>
          <Link to="/setup" className={navLink} activeProps={{ className: 'bg-muted font-medium', 'aria-current': 'page' }}>Setup</Link>
          <span className="flex-1" />
          <ThemeToggle />
        </nav>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-4xl p-4 outline-none sm:p-8">
        <Outlet />
      </main>
      <footer className="mx-auto max-w-4xl px-4 pb-8 text-xs text-muted-foreground sm:px-8">
        <details>
          <summary className="cursor-pointer">Keyboard shortcuts</summary>
          <p className="mt-1"><kbd>j</kbd> / <kbd>k</kbd> move between items, <kbd>n</kbd> creates a new Work Item, <kbd>Tab</kbd> reaches everything else.</p>
        </details>
      </footer>
      <FeedbackBubble />
    </>
  );
}

function RouteError({ error }: { error: unknown }) {
  return (
    <div role="alert" className="space-y-2 rounded-[var(--radius)] border border-destructive p-4">
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="text-sm">{error instanceof Error ? error.message : String(error)}</p>
      <Link to="/" className="text-sm underline">Back to Work Items</Link>
    </div>
  );
}
const NotFound = () => (
  <div className="space-y-2">
    <h1 className="text-lg font-semibold">Page not found</h1>
    <Link to="/" className="text-sm underline">Back to Work Items</Link>
  </div>
);
const Pending = () => <p role="status" className="text-muted-foreground">Loading…</p>;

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
const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: '/dashboard', component: DashboardPage });
const dailyAgendaRoute = createRoute({ getParentRoute: () => rootRoute, path: '/daily-agenda', component: DailyAgendaPage });
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: '/inbox', component: InboxPage });
const queuesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/queues', component: QueuesPage });
const queueDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/queues/$id',
  component: function QueueDetail() {
    const { id } = queueDetailRoute.useParams();
    const rejected = (useLocation().state as { rejected?: CreateQueueResponse['rejected'] }).rejected ?? [];
    return <QueueDetailPage key={id} id={id} rejected={rejected} />;
  },
});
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
  routeTree: rootRoute.addChildren([indexRoute, detailRoute, worktreeRoute, dashboardRoute, dailyAgendaRoute, inboxRoute, queuesRoute, queueDetailRoute, reposRoute, settingsRoute, setupRoute]),
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: NotFound,
  defaultPendingComponent: Pending,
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
