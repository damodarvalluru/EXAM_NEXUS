import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthProvider';
import { getAccessToken, setAccessToken } from '../../lib/api-client';

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

function AuthStatusProbe() {
  const { status, user } = useAuth();
  return <div>{user?.id ?? status}</div>;
}

describe('AuthProvider session restoration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setAccessToken(null);
  });

  it('keeps restoring after a temporary network failure', async () => {
    const user = {
      id: 'user-1',
      email: 'user@example.invalid',
      username: null,
      status: 'ACTIVE',
      globalRole: null,
      tenantId: 'tenant-1',
      tenantRoles: ['ORG_ADMIN'],
      permissions: [],
      mfaEnabled: false,
      profile: null,
    };
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: user }));
    vi.stubGlobal('fetch', fetchMock);
    setAccessToken('existing-access-token');

    render(
      <AuthProvider>
        <AuthStatusProbe />
      </AuthProvider>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(getAccessToken()).toBe('existing-access-token');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });

    expect(await screen.findByText('user-1')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
