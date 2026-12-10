import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, getAccessToken, setAccessToken } from './api-client';

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

const unauthenticated = {
  success: false,
  error: { code: 'UNAUTHENTICATED', message: 'Session is not authenticated' },
};

describe('API session restoration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setAccessToken(null);
  });

  it('preserves local session state and surfaces transient refresh failures', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(401, unauthenticated))
      .mockResolvedValueOnce(jsonResponse(503, {
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Database temporarily unavailable' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    setAccessToken('expired-access-token');

    await expect(apiGet('/auth/me')).rejects.toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(getAccessToken()).toBe('expired-access-token');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ credentials: 'include' });
  });

  it('restores a session with the httpOnly refresh cookie and retries the original request', async () => {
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
      .mockResolvedValueOnce(jsonResponse(401, unauthenticated))
      .mockResolvedValueOnce(jsonResponse(200, {
        success: true,
        data: { status: 'AUTHENTICATED', accessToken: 'restored-access-token', expiresIn: 900, user },
      }))
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: user }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiGet('/auth/me')).resolves.toEqual(user);
    expect(getAccessToken()).toBe('restored-access-token');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ credentials: 'include' });
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      headers: expect.objectContaining({ Authorization: 'Bearer restored-access-token' }),
    });
  });

  it('clears the access token when the refresh session is definitively invalid', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(401, unauthenticated))
      .mockResolvedValueOnce(jsonResponse(403, {
        success: false,
        error: { code: 'UNAUTHENTICATED', message: 'Refresh token is missing' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    setAccessToken('expired-access-token');

    await expect(apiGet('/auth/me')).rejects.toBeInstanceOf(ApiError);
    expect(getAccessToken()).toBeNull();
  });
});
