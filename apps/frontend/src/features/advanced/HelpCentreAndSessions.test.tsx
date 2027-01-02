import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { filterKnowledgeForRole } from '@examnexus/shared';
import { AuthProvider } from '../auth/AuthProvider';
import { AppShell } from '../../app/AppShell';
import { StudentHelpCentrePage } from '../examinations/StudentHelpCentrePage';
import { ExamNexusAssistant } from '../../components/assistant/ExamNexusAssistant';
import { apiGet, apiPost } from '../../lib/api-client';

vi.mock('../../lib/api-client', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status = 400, code?: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiUrl: vi.fn((path: string) => path),
  getAccessToken: vi.fn(() => null),
  setAccessToken: vi.fn(),
  subscribeAccessToken: vi.fn(() => () => undefined),
}));

function renderWithProviders(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Unified Help Centre & AI Assistant', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/assistant/knowledge') {
        return {
          audience: 'PUBLIC',
          aiConfigured: false,
          provider: null,
          mode: 'KNOWLEDGE_SEARCH',
          articles: filterKnowledgeForRole('PUBLIC'),
        };
      }
      throw new Error('Not authenticated');
    });
    vi.mocked(apiPost).mockResolvedValue({
      audience: 'PUBLIC',
      mode: 'KNOWLEDGE_SEARCH',
      provider: null,
      answer: 'Certificates carry the official ExamNexus Verification Seal.',
      sources: [
        {
          id: 'certificates-stamp-verification',
          title: 'Certificates, Official ExamNexus Stamp & Public Verification',
          category: 'RESULTS_CERTIFICATES',
          summary: 'Official verification stamp.',
          linkPath: '/verify-certificate',
        },
      ],
      notice: 'Knowledge search mode active.',
    });
  });

  it('renders Help Centre articles, filters by search, and dispatches Ask AI event', async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    renderWithProviders(<StudentHelpCentrePage />);

    expect(await screen.findByText('ExamNexus Help Centre')).toBeInTheDocument();
    expect(screen.getByText('Knowledge Search Mode')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Guideline Book/i })[0]).toHaveAttribute('href', '/guidelines');

    const search = screen.getByLabelText('Search Help Centre');
    fireEvent.change(search, { target: { value: 'Official ExamNexus Stamp' } });
    expect(await screen.findByText(/Certificates, Official ExamNexus Stamp/i)).toBeInTheDocument();

    const askButtons = screen.getAllByRole('button', { name: /Ask AI/i });
    fireEvent.click(askButtons[askButtons.length - 1]!);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'examnexus:open-assistant' }),
    );
    dispatchSpy.mockRestore();
  });

  it('opens ExamNexus Assistant FAB, sends a question, and renders source links', async () => {
    renderWithProviders(<ExamNexusAssistant />);
    const fab = screen.getByRole('button', { name: /Open ExamNexus AI Assistant/i });
    fireEvent.click(fab);

    expect(await screen.findByRole('dialog', { name: /ExamNexus AI Assistant/i })).toBeInTheDocument();
    const input = screen.getByLabelText('Question for ExamNexus Assistant');
    fireEvent.change(input, { target: { value: 'How do I verify a certificate?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));

    expect(
      await screen.findByText('Certificates carry the official ExamNexus Verification Seal.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Open$/i })).toHaveAttribute('href', '/verify-certificate');
  });

  it('shows Student Result Sessions menu item only to ORG_ADMIN users', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/auth/me') {
        return {
          id: 'org-admin-1',
          email: 'admin@org.test',
          globalRole: null,
          tenantId: 'tenant-1',
          tenantRoles: ['ORG_ADMIN'],
          permissions: ['org.profile.manage', 'org.dashboard.read'],
          mfaEnabled: false,
          mustChangePassword: false,
          profile: { firstName: 'Org', lastName: 'Admin', phone: null, avatarKey: null },
        };
      }
      if (path === '/assistant/knowledge') {
        return {
          audience: 'ORG_ADMIN',
          aiConfigured: false,
          provider: null,
          mode: 'KNOWLEDGE_SEARCH',
          articles: filterKnowledgeForRole('ORG_ADMIN'),
        };
      }
      return [];
    });

    const { unmount } = renderWithProviders(<AppShell />);
    const adminLink = await screen.findByRole('link', { name: 'Student Result Sessions' });
    expect(adminLink).toHaveAttribute('href', '/org/result-sessions');
    unmount();

    // Non-ORG_ADMIN staff should NOT see it
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/auth/me') {
        return {
          id: 'staff-1',
          email: 'staff@org.test',
          globalRole: null,
          tenantId: 'tenant-1',
          tenantRoles: ['FACULTY'],
          permissions: ['org.profile.manage', 'org.dashboard.read'],
          mfaEnabled: false,
          mustChangePassword: false,
          profile: { firstName: 'Staff', lastName: 'Member', phone: null, avatarKey: null },
        };
      }
      return [];
    });

    renderWithProviders(<AppShell />);
    await screen.findByText('staff@org.test');
    expect(screen.queryByRole('link', { name: 'Student Result Sessions' })).not.toBeInTheDocument();
  });
});
