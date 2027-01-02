import { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  ChevronRight,
  HelpCircle,
  House,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { PERMISSIONS } from '@examnexus/shared';
import { NAV_ITEMS, TENANT_NAV_ITEMS, type NavItem } from '../config/navigation';
import { useAuth } from '../features/auth/AuthProvider';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { apiUrl } from '../lib/api-client';
import { NotificationBell } from './NotificationBell';
import { ExamNexusAssistant } from '../components/assistant/ExamNexusAssistant';

/** Nav visibility mirrors the route permission gates in App.tsx. */
const NAV_PERMISSIONS: Record<string, readonly string[]> = {
  overview: [PERMISSIONS.PLATFORM_ORGANISATIONS_READ],
  organisations: [PERMISSIONS.PLATFORM_ORGANISATIONS_READ],
  verification: [PERMISSIONS.PLATFORM_VERIFICATION_REVIEW],
  users: [PERMISSIONS.PLATFORM_USERS_READ],
  roles: [PERMISSIONS.PLATFORM_ROLES_READ],
  examinations: [PERMISSIONS.ORG_EXAMINATIONS_MANAGE],
  'exam-attendance': [PERMISSIONS.ORG_EXAMINATIONS_READ, PERMISSIONS.ORG_EXAMINATIONS_MANAGE],
  'live-monitoring': [PERMISSIONS.ORG_LIVE_MONITORING],
  'integration-monitoring': [PERMISSIONS.PLATFORM_INTEGRATIONS_READ],
  candidates: [PERMISSIONS.ORG_CANDIDATES_READ],
  'question-bank': [PERMISSIONS.ORG_QUESTION_BANK_READ],
  evaluation: [PERMISSIONS.ORG_EXAMINATIONS_READ],
  reports: [PERMISSIONS.PLATFORM_REPORTS_READ],
  'security-centre': [PERMISSIONS.PLATFORM_SECURITY_READ],
  'auth-logs': [PERMISSIONS.PLATFORM_AUTH_EVENTS_READ],
  'audit-logs': [PERMISSIONS.PLATFORM_AUDIT_READ],
  'system-health': [PERMISSIONS.PLATFORM_MONITORING_READ],
  notifications: [PERMISSIONS.PLATFORM_MONITORING_READ],
  billing: [PERMISSIONS.PLATFORM_ORGANISATIONS_READ],
  support: [PERMISSIONS.PLATFORM_SUPPORT_MANAGE],
  configuration: [PERMISSIONS.PLATFORM_CONFIGURATION_MANAGE],
  incidents: [PERMISSIONS.PLATFORM_SECURITY_READ],
  'live-attempts': [PERMISSIONS.PLATFORM_MONITORING_READ],
  'tenant-dashboard': [PERMISSIONS.ORG_DASHBOARD_READ],
  'tenant-profile': [PERMISSIONS.ORG_PROFILE_MANAGE],
  'tenant-users': [PERMISSIONS.ORG_USERS_READ],
  'tenant-roles': [PERMISSIONS.ORG_ROLES_READ],
  'tenant-candidates': [PERMISSIONS.ORG_CANDIDATES_READ],
  'tenant-notifications': [PERMISSIONS.ORG_DASHBOARD_READ],
  'tenant-integrations': [PERMISSIONS.ORG_INTEGRATIONS_READ],
  'tenant-api-management': [PERMISSIONS.ORG_API_MANAGE],
  'advanced-evaluation': [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE],
  results: [
    PERMISSIONS.ORG_EVALUATION_READ,
    PERMISSIONS.ORG_EVALUATION_MANAGE,
  ],
  'results-approval': [PERMISSIONS.ORG_EVALUATION_MANAGE],
  'result-settings': [
    PERMISSIONS.ORG_EVALUATION_MANAGE,
    PERMISSIONS.ORG_PROFILE_MANAGE,
    PERMISSIONS.ORG_RESULTS_DISPLAY_MANAGE,
  ],
  proctoring: [PERMISSIONS.ORG_PROCTORING_READ],
  'advanced-reports': [PERMISSIONS.ORG_REPORTS_READ],
  certificates: [PERMISSIONS.ORG_CERTIFICATES_MANAGE],
  'result-sessions': [PERMISSIONS.ORG_PROFILE_MANAGE],
};

function useTheme() {
  const [dark, setDark] = useState(() => localStorage.getItem('examnexus-theme') === 'dark');
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('examnexus-theme', dark ? 'dark' : 'light');
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content',
      dark ? '#0B0E14' : '#0F766E',
    );
  }, [dark]);
  return { dark, toggle: () => setDark((value) => !value) };
}

export function AppShell() {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('examnexus-sidebar-collapsed') === 'true');
  const { dark, toggle } = useTheme();
  const { user, status, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const paletteClass = (() => {
    if (location.pathname === '/admin/login') return 'palette-admin';
    if (location.pathname.startsWith('/admin')) return 'palette-admin';
    if (location.pathname.startsWith('/org/live-monitoring') || location.pathname.startsWith('/org/proctoring')) return 'palette-proctor';
    if (location.pathname.startsWith('/org/results') || location.pathname.startsWith('/org/certificates') || location.pathname.startsWith('/results/') || location.pathname.startsWith('/verify-certificate')) return 'palette-results';
    if (location.pathname.startsWith('/org')) return 'palette-org';
    if (location.pathname.startsWith('/candidate/exams')) return 'palette-exam';
    if (location.pathname.startsWith('/candidate')) return 'palette-candidate';
    return 'palette-core';
  })();

  useEffect(() => {
    localStorage.setItem('examnexus-sidebar-collapsed', collapsed ? 'true' : 'false');
  }, [collapsed]);

  const isExamScreen = location.pathname.startsWith('/candidate/exams');
  const isAuthScreen = [
    '/login',
    '/admin/login',
    '/org/sign-in',
    '/mfa',
    '/register',
    '/verify-email',
    '/invitations/accept',
    '/password/forgot',
    '/password/reset',
  ].some((path) => location.pathname === path);
  const showDock = !isExamScreen && !isAuthScreen;
  const allNavItems = [...NAV_ITEMS, ...TENANT_NAV_ITEMS];
  const breadcrumbs = (() => {
    const segments = location.pathname.split('/').filter(Boolean).slice(0, 3);
    const labels: string[] = [];
    let prefix = '';
    for (const segment of segments) {
      prefix += `/${segment}`;
      const nav = allNavItems.find((item) => item.path === prefix);
      labels.push(nav?.label ?? segment.replace(/[-_]/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()));
    }
    return labels;
  })();

  const isPlatform = Boolean(user?.globalRole);
  const isTenant = Boolean(user?.tenantId);
  const permissions = user?.permissions ?? [];
  const candidateOnly = Boolean(
    user?.tenantRoles?.includes('CANDIDATE') &&
    user.tenantRoles.every((role) => role === 'CANDIDATE'),
  );
  const isOrgAdmin = Boolean(user?.tenantRoles?.includes('ORG_ADMIN'));
  const showInboxBell =
    status === 'authenticated' &&
    Boolean(user?.tenantId) &&
    permissions.includes(PERMISSIONS.ORG_DASHBOARD_READ);

  const hasPermission = (item: NavItem): boolean => {
    const required = NAV_PERMISSIONS[item.slug];
    if (!required?.length) return false;
    return (
      permissions.includes('*') || required.some((permission) => permissions.includes(permission))
    );
  };
  const visible = [...NAV_ITEMS, ...TENANT_NAV_ITEMS].filter((item) => {
    if (item.slug === 'logout') return status === 'authenticated';
    if (item.slug === 'profile') return status === 'authenticated';
    if (item.slug === 'activity') return status === 'authenticated';
    if (item.candidateOnly) return candidateOnly && isTenant;
    if (item.orgAdminOnly && !isOrgAdmin) return false;
    if (candidateOnly && item.tenant) return false;
    if (item.platform) return isPlatform && !isTenant && hasPermission(item);
    if (item.tenant) return isTenant && hasPermission(item);
    return false;
  });
  const workspace = visible.filter((item) => item.path);
  const planned = visible.filter((item) => !item.path);

  const renderLink = (item: NavItem) => {
    const Icon = item.icon;
    if (item.slug === 'logout') {
      return (
        <li key={item.slug}>
          <button
            type="button"
            title={collapsed ? item.label : undefined}
            onClick={() => void logout().then(() => navigate('/login'))}
            className={`shell-nav-link group flex w-full items-center gap-3 px-3 hover:bg-danger/[0.07] hover:text-danger ${collapsed ? 'lg:justify-center lg:px-2' : ''}`}
          >
            <Icon size={17} className="shrink-0 transition-transform duration-150 group-hover:scale-105" />
            <span className={`shell-nav-label flex-1 text-left ${collapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
          </button>
        </li>
      );
    }
    return (
      <li key={`${item.slug}-${item.path}`}>
        <NavLink
          to={item.path!}
          title={collapsed ? item.label : undefined}
          onClick={() => setOpen(false)}
          className={`shell-nav-link group flex items-center gap-3 px-3 no-underline ${collapsed ? 'lg:justify-center lg:px-2' : ''}`}
        >
          <Icon size={17} className="shrink-0 transition-transform duration-150 group-hover:scale-105" />
          <span className={`shell-nav-label flex-1 truncate ${collapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
        </NavLink>
      </li>
    );
  };

  return (
    <div className={`relative min-h-screen bg-canvas text-ink ${paletteClass}`}>
      <div
        aria-hidden="true"
        className={`app-ambient-bg ${isExamScreen ? 'app-ambient-quiet' : ''}`}
      >
        <span className="app-ambient-orb app-ambient-orb-1" />
        <span className="app-ambient-orb app-ambient-orb-2" />
        <span className="app-ambient-orb app-ambient-orb-3" />
        <span className="app-ambient-ring app-ambient-ring-1" />
        <span className="app-ambient-ring app-ambient-ring-2" />
      </div>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-brand focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-brand"
      >
        Skip to main content
      </a>
      <header className="shell-header sticky top-0 z-30 flex h-16 items-center justify-between border-b border-line px-4 lg:px-6">
        <div className="flex items-center gap-3">
          <Link
            to="/admin/login"
            className="rounded-xl p-2 text-brand no-underline transition hover:bg-brand/10"
            aria-label="Super Admin sign in"
            title="Super Admin sign in"
          >
            <ShieldCheck size={20} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className="rounded-xl p-2 text-muted transition hover:bg-surface-2 hover:text-ink lg:hidden"
            onClick={() => setOpen((value) => !value)}
            aria-label="Toggle navigation"
          >
            {open ? <X size={20} /> : <Menu size={20} />}
          </button>
          <button
            type="button"
            className="hidden rounded-xl p-2 text-muted transition hover:bg-surface-2 hover:text-ink lg:inline-flex"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <Link to="/" className="group flex items-center gap-2.5 no-underline">
            <span className="shell-brand-mark seal-mark relative grid h-9 w-9 place-items-center rounded-lg text-sm font-bold transition-transform duration-200 group-hover:scale-[1.04]">
              EX
            </span>
            <span className="font-display text-base font-bold tracking-tight text-ink">ExamNexus</span>
          </Link>
          {breadcrumbs.length > 0 && (
            <nav aria-label="Breadcrumb" className="ml-2 hidden items-center gap-1.5 border-l border-line pl-3 text-xs text-muted md:flex">
              {breadcrumbs.map((crumb, idx) => (
                <span key={`${crumb}-${idx}`} className="flex items-center gap-1.5">
                  {idx > 0 && <ChevronRight size={12} className="opacity-50" aria-hidden="true" />}
                  <span className={idx === breadcrumbs.length - 1 ? 'font-medium text-ink' : ''}>
                    {crumb}
                  </span>
                </span>
              ))}
            </nav>
          )}
        </div>
        <div className="flex items-center gap-2">
          {showInboxBell && <NotificationBell />}
          {!isExamScreen && (
            <Link
              to="/help-centre"
              className="rounded-lg border border-transparent p-2 text-muted no-underline transition hover:border-line hover:bg-surface-2 hover:text-ink"
              aria-label="Open Help Centre"
              title="Help Centre"
            >
              <HelpCircle size={18} />
            </Link>
          )}
          <button
            type="button"
            className="shell-theme-toggle rounded-lg border border-transparent p-2 text-muted transition hover:border-line hover:bg-surface-2 hover:text-ink"
            onClick={toggle}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          {status === 'authenticated' && user ? (
            <div className="flex items-center gap-2">
              {user.profile?.avatarKey && (
                <img
                  className="h-8 w-8 rounded-full border border-line object-cover"
                  src={`${apiUrl(`/auth/users/${encodeURIComponent(user.id)}/avatar`)}?v=${encodeURIComponent(user.profile.avatarKey)}`}
                  alt=""
                />
              )}
              <div className="hidden text-right sm:block">
                <p className="text-xs font-medium">{user.email}</p>
                <p className="text-[10px] text-muted">{user.globalRole ?? 'Organisation user'}</p>
              </div>
              <span className="shell-status-dot hidden sm:block" aria-hidden="true" />
              <span className="hidden sm:inline-flex">
                <Badge tone="success">Signed in</Badge>
              </span>
              <Button
                variant="ghost"
                onClick={() => void logout().then(() => navigate('/login'))}
                aria-label="Sign out"
              >
                <LogOut size={16} />
              </Button>
            </div>
          ) : (
            <Link
              to="/login"
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-ink no-underline hover:bg-surface-2"
            >
              Sign in
            </Link>
          )}
        </div>
      </header>

      <div className="relative flex">
        {open && (
          <div
            className="shell-overlay fixed inset-0 top-16 z-20 lg:hidden"
            aria-hidden="true"
            onClick={() => setOpen(false)}
          />
        )}
        <aside
          className={`${open ? 'shell-drawer fixed inset-y-0 left-0 top-16 z-30 block w-72 shadow-3' : 'hidden'} shell-sidebar transition-[width] duration-300 ease-expo lg:sticky lg:top-16 lg:block lg:h-[calc(100vh-4rem)] lg:shrink-0 lg:shadow-none ${collapsed ? 'lg:w-[76px]' : 'lg:w-72'}`}
        >
          <nav className="h-full overflow-y-auto border-r border-line p-3">
            {workspace.length > 0 && (
              <>
                <p className={`shell-eyebrow px-3 py-2 ${collapsed ? 'lg:hidden' : ''}`}>
                  Workspace
                </p>
                <ul className="space-y-0.5">{workspace.map(renderLink)}</ul>
              </>
            )}
            {planned.length > 0 && (
              <>
                <p className={`shell-eyebrow mt-5 px-3 py-2 ${collapsed ? 'lg:hidden' : ''}`}>
                  Planned
                </p>
                <ul className="space-y-0.5">
                  {planned.slice(0, 12).map((item) => (
                    <li key={item.slug}>
                      <NavLink
                        to={`/module/${item.slug}`}
                        title={collapsed ? item.label : undefined}
                        onClick={() => setOpen(false)}
                        className={`shell-nav-link group flex items-center gap-3 px-3 no-underline ${collapsed ? 'lg:justify-center lg:px-2' : ''}`}
                      >
                        <item.icon size={17} className="shrink-0 transition-transform duration-150 group-hover:scale-105" />
                        <span className={`shell-nav-label flex-1 truncate ${collapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </nav>
        </aside>

        <main id="main-content" className={`min-w-0 flex-1 p-4 lg:p-8 ${showDock ? 'pb-28 lg:pb-28' : 'pb-8'} ${isExamScreen ? 'exam-static' : ''}`}>
          <div key={isExamScreen ? 'exam-static' : location.pathname} className={isExamScreen ? '' : 'page-enter'}>
            <Outlet />
          </div>
        </main>
      </div>

      {showDock && (
      <nav
        className="shell-dock fixed inset-x-3 bottom-3 z-40 mx-auto grid max-w-md grid-cols-4 border border-line p-1.5 lg:inset-x-auto lg:right-6 lg:w-96"
        aria-label="Quick navigation"
      >
        {[
          { label: 'Home', path: '/', icon: House, end: true },
          { label: 'Settings', path: '/settings', icon: Settings },
          { label: 'Activity', path: '/activity', icon: Activity },
          { label: 'Instructions', path: '/instructions', icon: BookOpen },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.end}
              className="shell-dock-link group flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-xs font-medium no-underline"
            >
              <Icon
                size={18}
                className="transition-transform duration-200 group-hover:-translate-y-0.5"
              />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
      )}
      {!isExamScreen && <ExamNexusAssistant />}
    </div>
  );
}
