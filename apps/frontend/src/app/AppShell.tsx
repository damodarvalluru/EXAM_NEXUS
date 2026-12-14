import { useEffect, useState } from 'react';
import { Activity, BookOpen, House, LogOut, Menu, Moon, Settings, ShieldCheck, Sun, X } from 'lucide-react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { PERMISSIONS } from '@examnexus/shared';
import { NAV_ITEMS, TENANT_NAV_ITEMS, type NavItem } from '../config/navigation';
import { useAuth } from '../features/auth/AuthProvider';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { apiUrl } from '../lib/api-client';

/** Nav visibility mirrors the route permission gates in App.tsx. */
const NAV_PERMISSIONS: Record<string, readonly string[]> = {
  overview: [PERMISSIONS.PLATFORM_ORGANISATIONS_READ],
  organisations: [PERMISSIONS.PLATFORM_ORGANISATIONS_READ],
  verification: [PERMISSIONS.PLATFORM_VERIFICATION_REVIEW],
  users: [PERMISSIONS.PLATFORM_USERS_READ],
  roles: [PERMISSIONS.PLATFORM_ROLES_READ],
  examinations: [PERMISSIONS.ORG_EXAMINATIONS_MANAGE],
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
    PERMISSIONS.ORG_REPORTS_READ,
    PERMISSIONS.ORG_RESULTS_DISPLAY_MANAGE,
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
};

function useTheme() {
  const [dark, setDark] = useState(() => localStorage.getItem('examnexus-theme') === 'dark');
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('examnexus-theme', dark ? 'dark' : 'light');
  }, [dark]);
  return { dark, toggle: () => setDark((value) => !value) };
}

export function AppShell() {
  const [open, setOpen] = useState(false);
  const { dark, toggle } = useTheme();
  const { user, status, logout } = useAuth();
  const navigate = useNavigate();

  const isPlatform = Boolean(user?.globalRole);
  const isTenant = Boolean(user?.tenantId);
  const permissions = user?.permissions ?? [];
  const candidateOnly = Boolean(
    user?.tenantRoles?.includes('CANDIDATE') &&
    user.tenantRoles.every((role) => role === 'CANDIDATE'),
  );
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
            onClick={() => void logout().then(() => navigate('/login'))}
            className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] text-muted transition-all duration-200 hover:bg-danger/[0.06] hover:text-danger"
          >
            <Icon size={16} className="shrink-0 transition-transform duration-200 group-hover:scale-110" />
            <span className="flex-1 text-left">{item.label}</span>
          </button>
        </li>
      );
    }
    return (
      <li key={`${item.slug}-${item.path}`}>
        <NavLink
          to={item.path!}
          onClick={() => setOpen(false)}
          className={({ isActive }) =>
            `group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] no-underline transition-all duration-200 ${
              isActive
                ? 'bg-brand/[0.10] font-semibold text-brand shadow-[inset_3px_0_0_0_rgba(37,99,235,1)]'
                : 'text-muted hover:bg-surface-2 hover:text-ink'
            }`
          }
        >
          <Icon size={16} className="shrink-0 transition-transform duration-200 group-hover:scale-110" />
          <span className="flex-1">{item.label}</span>
          <span className={`text-[10px] ${item.path ? '' : ''} opacity-70`}>P{item.phase}</span>
        </NavLink>
      </li>
    );
  };

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-line/70 bg-surface/75 px-4 shadow-[0_1px_2px_rgba(15,23,42,0.03),0_8px_24px_rgba(15,23,42,0.04)] backdrop-blur-xl lg:px-6">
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
          <Link to="/" className="group flex items-center gap-2.5 no-underline">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-[linear-gradient(135deg,#2563eb_0%,#4f46e5_100%)] text-sm font-bold text-white shadow-[0_6px_16px_rgba(37,99,235,0.35)] transition-transform duration-200 group-hover:scale-[1.03]">
              EX
            </span>
            <span className="text-base font-bold tracking-tight text-ink">ExamNexus</span>
          </Link>
          <span className="ml-2 hidden rounded-full border border-brand/15 bg-brand/[0.06] px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-brand sm:inline">
            Phases 2-7 delivered
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded-xl border border-transparent p-2 text-muted transition hover:border-line hover:bg-surface-2 hover:text-ink"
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
              <Badge tone="success">Signed in</Badge>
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

      <div className="flex">
        <aside
          className={`${open ? 'block' : 'hidden'} lg:sticky lg:top-16 lg:block lg:h-[calc(100vh-4rem)] lg:w-72 lg:shrink-0`}
        >
          <nav className="h-full overflow-y-auto border-b border-line/70 bg-surface/60 p-3 backdrop-blur-md lg:border-b-0 lg:border-r">
            {workspace.length > 0 && (
              <>
                <p className="px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted/90">
                  Workspace
                </p>
                <ul className="space-y-0.5">{workspace.map(renderLink)}</ul>
              </>
            )}
            {planned.length > 0 && (
              <>
                <p className="mt-5 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted/90">
                  Planned
                </p>
                <ul className="space-y-0.5">
                  {planned.slice(0, 12).map((item) => (
                    <li key={item.slug}>
                      <NavLink
                        to={`/module/${item.slug}`}
                        onClick={() => setOpen(false)}
                        className={({ isActive }) =>
                          `group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] no-underline transition-all duration-200 ${
                            isActive
                              ? 'bg-brand/[0.10] font-semibold text-brand shadow-[inset_3px_0_0_0_rgba(37,99,235,1)]'
                              : 'text-muted hover:bg-surface-2 hover:text-ink'
                          }`
                        }
                      >
                        <item.icon size={16} className="shrink-0 transition-transform duration-200 group-hover:scale-110" />
                        <span className="flex-1">{item.label}</span>
                        <span className="text-[10px] opacity-70">P{item.phase}</span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 p-4 pb-28 lg:p-8 lg:pb-28">
          <Outlet />
        </main>
      </div>

      <nav
        className="fixed inset-x-3 bottom-3 z-40 mx-auto grid max-w-md grid-cols-4 rounded-2xl border border-line/70 bg-surface/80 p-1.5 shadow-[0_12px_35px_rgba(15,23,42,0.18),0_0_0_1px_rgba(255,255,255,0.4)] backdrop-blur-xl lg:inset-x-auto lg:right-6 lg:w-96"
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
              className={({ isActive }) =>
                `group flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[10px] font-medium no-underline transition-all duration-200 ${isActive ? 'bg-brand text-brand-strong shadow-sm' : 'text-muted hover:bg-surface-2 hover:text-ink'}`
              }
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
    </div>
  );
}
