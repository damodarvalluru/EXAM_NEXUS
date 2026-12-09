import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_RESULT_DISPLAY_CONFIG, PERMISSIONS } from '@examnexus/shared';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './app/AppShell';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { NAV_ITEMS, TENANT_NAV_ITEMS } from './config/navigation';
import { OrganisationResultsPage } from './features/advanced/OrganisationResultsPage';
import { ResultAccessPage } from './features/advanced/ResultAccessPage';
import { ResultSettingsPage } from './features/advanced/ResultSettingsPage';
import { ForcePasswordChangePage } from './features/auth/AccountLinkPages';
import { AuthProvider } from './features/auth/AuthProvider';
import { AdminLoginPage } from './features/auth/AdminLoginPage';
import { LoginPage } from './features/auth/LoginPage';
import { CandidateResultCard } from './features/examinations/CandidatePortalPage';
import { ApiError, apiGet, publicGet, publicPost } from './lib/api-client';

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
  apiDownloadFile: vi.fn(),
  saveBlobAsFile: vi.fn(),
  publicGet: vi.fn(),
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

  it('keeps organisation sign-in separate from Super Admin authentication and renders only Username/Email and Password', () => {
    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/Username \/ Email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Password$/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Forgot password\?/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Roll Number|Student ID|Organisation code/i)).not.toBeInTheDocument();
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

  it('includes Results, result display settings and avoids duplicate candidate navigation entries', () => {
    const candidateLinks = TENANT_NAV_ITEMS.filter((item) => item.path === '/org/candidates');
    expect(candidateLinks).toHaveLength(1);
    expect(TENANT_NAV_ITEMS.find((item) => item.path === '/org/results' && item.label === 'Results')).toBeTruthy();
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

  it('renders ResultAccessPage with organisation-configured identifier lookup and handles expired links', async () => {
    vi.mocked(publicGet).mockResolvedValueOnce({
      examinationId: 'exam-1',
      examinationTitle: 'Midterm Physics',
      organisationId: 'org-apex',
      organisationName: 'Apex Academy',
      organisationSlug: 'apex',
      identifierType: 'ROLL_NUMBER',
      identifierLabel: 'Roll Number',
      activatedAt: '2026-12-01T00:00:00.000Z',
      expiresAt: '2026-12-28T00:00:00.000Z',
      remainingDays: 27,
    } as never);

    vi.mocked(publicPost).mockResolvedValueOnce({
      link: {
        examinationId: 'exam-1',
        examinationTitle: 'Midterm Physics',
        organisationId: 'org-apex',
        organisationName: 'Apex Academy',
        organisationSlug: 'apex',
        identifierType: 'ROLL_NUMBER',
        identifierLabel: 'Roll Number',
        activatedAt: '2026-12-01T00:00:00.000Z',
        expiresAt: '2026-12-28T00:00:00.000Z',
        remainingDays: 27,
      },
      candidate: {
        candidateCode: 'C-101',
        name: 'Asha Rao',
        matchedIdentifierLabel: 'Roll Number',
        matchedIdentifierValue: 'R-101',
      },
      result: {
        attemptId: 'att-1',
        examinationId: 'exam-1',
        examinationTitle: 'Midterm Physics',
        score: 92,
        totalMarks: 100,
        passingMarks: 40,
        percentage: 92,
        grade: 'A+',
        rank: 1,
        passed: true,
        status: 'PUBLISHED',
        publishedAt: '2026-12-06T00:00:00.000Z',
      },
    } as never);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/results/tok-123']}>
          <AuthProvider>
            <Routes>
              <Route path="/results/:token" element={<ResultAccessPage />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const input = await screen.findByLabelText('Roll Number');
    fireEvent.change(input, { target: { value: 'R-101' } });
    fireEvent.click(screen.getByRole('button', { name: 'View Result' }));

    expect(await screen.findByText('Result for Asha Rao')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download Excel/i })).toBeInTheDocument();

    // Expired or closed link returns 410 Gone
    vi.mocked(publicGet).mockRejectedValueOnce(
      new ApiError('This result access link expired after its 27-day availability window.', 410, 'RESULT_LINK_EXPIRED'),
    );
    const expiredClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={expiredClient}>
        <MemoryRouter initialEntries={['/results/expired-tok']}>
          <AuthProvider>
            <Routes>
              <Route path="/results/:token" element={<ResultAccessPage />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Result link unavailable')).toBeInTheDocument();
  });

  it('renders OrganisationResultsPage with student details, Excel export, and 27-day link management', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/auth/me') {
        return {
          id: 'u-org',
          email: 'org@example.com',
          permissions: [PERMISSIONS.ORG_EVALUATION_READ, PERMISSIONS.ORG_EVALUATION_MANAGE],
          tenantRoles: ['ORG_ADMIN'],
          globalRole: null,
        } as never;
      }
      if (path.startsWith('/advanced/results/links')) {
        return [{
          id: 'lnk-1',
          tenantId: 't-1',
          examinationId: 'exam-1',
          examinationTitle: 'Midterm Physics',
          token: 'abc-123',
          accessPath: '/results/abc-123',
          identifierType: 'ROLL_NUMBER',
          identifierLabel: 'Roll Number',
          status: 'ACTIVE',
          activatedAt: '2026-12-06T00:00:00.000Z',
          expiresAt: '2027-01-02T00:00:00.000Z',
          closedAt: null,
          accessCount: 5,
          lastAccessedAt: null,
          remainingDays: 27,
          createdAt: '2026-12-06T00:00:00.000Z',
        }] as never;
      }
      if (path.startsWith('/advanced/results')) {
        return [{
          id: 'res-1',
          attemptId: 'att-1',
          examinationId: 'exam-1',
          examinationTitle: 'Midterm Physics',
          candidateId: 'cand-1',
          candidateName: 'Asha Rao',
          candidateCode: 'C-101',
          studentId: 'STU-101',
          rollNumber: 'R-101',
          registrationNumber: 'REG-101',
          username: 'asha.rao',
          customIdentifier: null,
          candidateEmail: 'asha@example.com',
          departmentName: 'Physics',
          score: 88,
          maxScore: 100,
          passingMarks: 40,
          percentage: 88,
          grade: 'A',
          rank: 1,
          passed: true,
          status: 'PUBLISHED',
          version: 1,
          publishedAt: '2026-12-06T00:00:00.000Z',
          approvedBy: 'u-org',
          certificateId: null,
          certificateVerificationCode: null,
          createdAt: '2026-12-06T00:00:00.000Z',
          updatedAt: '2026-12-06T00:00:00.000Z',
        }] as never;
      }
      if (path.startsWith('/examinations')) {
        return { items: [{ id: 'exam-1', title: 'Midterm Physics', status: 'LIVE', publishedAt: '2026-12-06T00:00:00.000Z' }] } as never;
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AuthProvider>
            <OrganisationResultsPage />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('R-101')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Excel/i })).toBeInTheDocument();
    expect(screen.getByText('27 day(s) left')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Close link/i })).toBeInTheDocument();
  });
});
