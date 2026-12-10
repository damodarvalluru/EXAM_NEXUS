import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthProvider';
import { ExaminationAccessPage } from './ExaminationAccessPage';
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
  apiDownloadFile: vi.fn(),
  saveBlobAsFile: vi.fn(),
  publicGet: vi.fn(),
  publicPost: vi.fn(),
  getAccessToken: vi.fn(() => null),
  setAccessToken: vi.fn(),
  subscribeAccessToken: vi.fn(() => () => undefined),
}));

describe('ExaminationAccessPage login assistance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiGet).mockRejectedValue(new Error('No active session'));
    vi.mocked(publicGet).mockImplementation(async (path) => {
      if (path.includes('/links/')) {
        return {
          examinationId: 'exam-1',
          examinationTitle: 'Physics test',
          organisationId: 'org-1',
          organisationName: 'North School',
          organisationSlug: 'north',
          identifierType: 'ROLL_NUMBER',
          identifierLabel: 'Roll Number',
          activatedAt: '2026-12-01T00:00:00.000Z',
          expiresAt: '2026-12-20T00:00:00.000Z',
          remainingDays: 10,
          durationMinutes: 60,
          startsAt: null,
          endsAt: null,
          passwordRequired: true,
        };
      }
      return [{ id: 'org-1', name: 'North School', slug: 'north' }];
    });
    vi.mocked(publicPost).mockResolvedValue({
      status: 'ENROLMENT_REQUIRED',
      reason: 'NOT_ENROLLED',
    });
  });

  it('reveals each assistance form only after its short-form option is selected', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/exam/access-token']}>
          <AuthProvider>
            <Routes>
              <Route path="/exam/:token" element={<ExaminationAccessPage />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByPlaceholderText('Enter your Roll Number'), {
      target: { value: 'R-100' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter your student portal password'), {
      target: { value: 'StudentPass#123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Continue' }));
    await screen.findByRole('heading', { name: 'Your organisation has not enrolled you for this exam.' });

    expect(screen.getByRole('link', { name: 'Student Help Centre' })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('First name *')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Your name')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send Data to Organisation for Enrollment' }));
    expect(await screen.findByPlaceholderText('First name *')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Your name')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send Notification to Organisation Directly' }));
    await waitFor(() => {
      expect(screen.queryByPlaceholderText('First name *')).not.toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText('Your name')).toBeInTheDocument();
  });
});
