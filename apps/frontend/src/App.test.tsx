import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_RESULT_DISPLAY_CONFIG, PERMISSIONS } from '@examnexus/shared';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './app/AppShell';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { NAV_ITEMS, TENANT_NAV_ITEMS } from './config/navigation';
import { ResultSettingsPage } from './features/advanced/ResultSettingsPage';
import { ForcePasswordChangePage } from './features/auth/AccountLinkPages';
import { AuthProvider } from './features/auth/AuthProvider';
import { AdminLoginPage } from './features/auth/AdminLoginPage';
import { LoginPage } from './features/auth/LoginPage';
import { CandidateResultCard } from './features/examinations/CandidatePortalPage';
import { apiGet } from './lib/api-client';

vi.mock('./lib/api-client', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status = 400, code?: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  apiGet: vi.fn(() => Promise.reject(new Error('Not authenticated'))),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  publicPost: vi.fn(),
  getAccessToken: vi.fn(() => null),
  setAccessToken: vi.fn(),
  subscribeAccessToken: vi.fn(() => () => undefined),
}));

describe('Phase 2 and 3 screens', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiGet).mockImplementation(() => Promise.reject(new Error('Not authenticated')));
  });

  it('keeps organisation sign-in separate from Super Admin authentication', () => {
    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/Email or username/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Sign in$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue with Google/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Super Admin PIN/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/PIN/i)).not.toBeInTheDocument();
  });

  it('renders distinct password and PIN methods in the Super Admin portal', () => {
    const { container } = render(
      <MemoryRouter>
        <AuthProvider>
          <AdminLoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );
    const passwordTab = screen.getByRole('tab', { name: 'Password' });
    const pinTab = screen.getByRole('tab', { name: 'PIN' });
    expect(passwordTab).toHaveAttribute('aria-selected', 'true');
    expect(pinTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByLabelText('Super Admin password')).toBeInTheDocument();
    expect(screen.queryByLabelText('Super Admin PIN')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Sign in$/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Email or username/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Google/i })).not.toBeInTheDocument();
    expect(container.querySelector('svg')).toBeTruthy();

    fireEvent.click(pinTab);
    expect(pinTab).toHaveAttribute('aria-selected', 'true');
    expect(passwordTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByLabelText('Super Admin PIN')).toBeInTheDocument();
    expect(screen.queryByLabelText('Super Admin password')).not.toBeInTheDocument();
    expect(screen.getByText(/same Super Admin permissions/i)).toBeInTheDocument();
  });

  it('puts the Super Admin sign-in icon at the far left of the shell', () => {
    const { container } = render(
      <MemoryRouter>
        <AuthProvider>
          <AppShell />
        </AuthProvider>
      </MemoryRouter>,
    );
    const headerStart = container.querySelector('header')?.firstElementChild;
    expect(headerStart?.querySelector('a[aria-label="Super Admin sign in"]')).toBeTruthy();
  });

  it('redirects unauthenticated admin routes to the admin login screen', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/overview']}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/login" element={<p>Admin login screen</p>} />
            <Route
              path="/admin/overview"
              element={<ProtectedRoute><p>Admin overview</p></ProtectedRoute>}
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Admin login screen')).toBeInTheDocument();
    expect(screen.queryByText('Admin overview')).not.toBeInTheDocument();
  });

  it('routes Phase 5 and 6 modules to real working screens', () => {
    const slugs = ['tenant-integrations', 'security-centre', 'reports', 'system-health', 'support', 'configuration'];
    for (const slug of slugs) {
      const item = [...NAV_ITEMS, ...TENANT_NAV_ITEMS].find((nav) => nav.slug === slug);
      expect(item?.path).toBeTruthy();
      expect(item?.phase).toBeGreaterThanOrEqual(5);
    }
  });

  it('includes result display settings and avoids duplicate candidate navigation entries', () => {
    const candidateLinks = TENANT_NAV_ITEMS.filter((item) => item.path === '/org/candidates');
    expect(candidateLinks).toHaveLength(1);
    expect(TENANT_NAV_ITEMS.find((item) => item.path === '/org/results/settings')).toBeTruthy();
  });

  it('renders ForcePasswordChangePage and validates matching passwords', () => {
    render(
      <MemoryRouter>
        <AuthProvider>
          <ForcePasswordChangePage />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('Change temporary password')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Temporary password'), { target: { value: 'TempPass1!' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'StrongPass1!' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'Mismatch1!' } });
    expect(screen.getByRole('button', { name: 'Set permanent password' })).toBeDisabled();
  });

  it('renders ResultSettingsPage visibility toggles and grade scale for authorised roles', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/auth/me') {
        return {
          id: 'u-org',
          email: 'org@example.com',
          permissions: [PERMISSIONS.ORG_EVALUATION_MANAGE],
          tenantRoles: ['ORG_ADMIN'],
          globalRole: null,
        } as never;
      }
      if (path === '/organisations/me/result-settings') {
        return DEFAULT_RESULT_DISPLAY_CONFIG as never;
      }
      throw new Error(`Unexpected path ${path}`);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AuthProvider>
            <ResultSettingsPage />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Student result visibility')).toBeInTheDocument();
    expect(screen.getByText('Show rank')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save result settings' })).toBeInTheDocument();
  });

  it('renders only authorised result fields in CandidateResultCard', () => {
    render(
      <CandidateResultCard
        result={{
          attemptId: 'att-1',
          examinationId: 'ex-1',
          examinationTitle: 'Midterm Physics',
          score: 85,
          totalMarks: 100,
          passingMarks: 40,
          percentage: null,
          grade: null,
          rank: null,
          passed: true,
          subjectBreakdown: null,
          detailedAnswers: null,
          visibleFields: {
            showTotalMarks: true,
            showMarksObtained: true,
            showPercentage: false,
            showGrade: false,
            showRank: false,
            showSubjectWiseMarks: false,
            showPassFailStatus: true,
            showDetailedAnswers: false,
            showCorrectAnswers: false,
          },
          status: 'PUBLISHED',
          publishedAt: '2026-12-06T00:00:00.000Z',
        }}
      />,
    );
    expect(screen.getByText('Marks obtained')).toBeInTheDocument();
    expect(screen.getByText('85 / 100')).toBeInTheDocument();
    expect(screen.getByText('PASSED')).toBeInTheDocument();
    expect(screen.queryByText('Percentage')).not.toBeInTheDocument();
    expect(screen.queryByText('Grade')).not.toBeInTheDocument();
    expect(screen.queryByText('Rank')).not.toBeInTheDocument();
  });
});
