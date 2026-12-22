import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider';
import { OrganisationSignInPage } from './OrganisationSignInPage';
import { apiGet, publicGet, publicPost } from '../../lib/api-client';

vi.mock('../../lib/api-client', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    code: string;
    constructor(message: string, status = 400, code = 'ERROR') {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  publicGet: vi.fn(),
  publicPost: vi.fn(),
  getAccessToken: vi.fn(() => null),
  setAccessToken: vi.fn(),
  subscribeAccessToken: vi.fn(() => () => undefined),
}));

vi.mock('./firebase', () => ({
  isGoogleSignInConfigured: () => false,
  getIdTokenWithGoogle: vi.fn(),
}));

describe('OrganisationSignInPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiGet).mockRejectedValue(new Error('Unauthenticated'));
    vi.mocked(publicGet).mockImplementation(async (path) => {
      if (path === '/organisations/public/approved') {
        return [
          { id: 'org-1', name: 'Apex Institute', slug: 'apex' },
          { id: 'org-2', name: 'Beacon Academy', slug: 'beacon' },
        ];
      }
      if (path === '/organisations/public/apex/departments') {
        return {
          organisationId: 'org-1',
          organisationName: 'Apex Institute',
          organisationSlug: 'apex',
          departments: [{ id: 'd-1', code: 'APEX_EVAL', name: 'Apex Evaluation Dept' }],
          roles: [{ id: 'r-1', name: 'EVALUATION_DEPARTMENT' }],
        };
      }
      if (path === '/organisations/public/beacon/departments') {
        return {
          organisationId: 'org-2',
          organisationName: 'Beacon Academy',
          organisationSlug: 'beacon',
          departments: [{ id: 'd-2', code: 'BEACON_QP', name: 'Beacon Question Setting' }],
          roles: [{ id: 'r-2', name: 'QUESTION_PAPER_SETTING_DEPARTMENT' }],
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });
  });

  function renderPage() {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MemoryRouter initialEntries={['/org/sign-in']}>
            <Routes>
              <Route path="/org/sign-in" element={<OrganisationSignInPage />} />
              <Route path="/org/dashboard" element={<p>Org Dashboard</p>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );
  }

  it('shows only Admin Login and Staff Login initially, and loads departments only after selecting an approved organisation', async () => {
    renderPage();

    expect(screen.getByRole('button', { name: 'Admin Login' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Staff Login' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Staff Login' }));

    const orgSelect = await screen.findByLabelText('Approved organisation');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Apex Institute (apex)' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Beacon Academy (beacon)' })).toBeInTheDocument();
    });

    // Departments dropdown must not be shown before choosing an organisation
    expect(screen.queryByLabelText('Department')).not.toBeInTheDocument();

    fireEvent.change(orgSelect, { target: { value: 'apex' } });

    await screen.findByLabelText('Department');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Apex Evaluation Dept' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'Beacon Question Setting' })).not.toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'EVALUATION_DEPARTMENT' })).toBeInTheDocument();
    });

    // Switching organisations fetches and swaps departments dynamically
    fireEvent.change(orgSelect, { target: { value: 'beacon' } });
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Beacon Question Setting' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'Apex Evaluation Dept' })).not.toBeInTheDocument();
    });

    vi.mocked(publicPost).mockResolvedValue({
      status: 'AUTHENTICATED',
      accessToken: 'tok',
      expiresIn: 900,
      user: {
        id: 'u1',
        email: 'setter@beacon.edu',
        username: null,
        status: 'ACTIVE',
        globalRole: null,
        tenantId: 'org-2',
        tenantRoles: ['QUESTION_PAPER_SETTING_DEPARTMENT'],
        permissions: ['org.dashboard.read'],
        mfaEnabled: false,
        profile: null,
      },
    });

    fireEvent.change(screen.getByLabelText('Username or email'), { target: { value: 'setter@beacon.edu' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPass123!' } });
    fireEvent.change(screen.getByLabelText('Department'), { target: { value: 'BEACON_QP' } });
    fireEvent.change(screen.getByLabelText('Assigned role'), { target: { value: 'QUESTION_PAPER_SETTING_DEPARTMENT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await screen.findByText('Org Dashboard');
  });
});
