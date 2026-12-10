import type { ApiResponse, AuthenticatedResult } from '@examnexus/shared';

const configuredApiOrigin = import.meta.env.VITE_API_ORIGIN?.trim().replace(/\/+$/, '');
const isLocalApiOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/i.test(
  configuredApiOrigin ?? '',
);
const isDifferentVercelOrigin =
  import.meta.env.PROD &&
  typeof window !== 'undefined' &&
  window.location.hostname.endsWith('.vercel.app') &&
  /^https:\/\/[^/]+\.vercel\.app$/i.test(configuredApiOrigin ?? '') &&
  configuredApiOrigin !== window.location.origin;
const API_ORIGIN =
  configuredApiOrigin && !(import.meta.env.PROD && isLocalApiOrigin) && !isDifferentVercelOrigin
    ? configuredApiOrigin
    : import.meta.env.PROD
      ? ''
      : 'http://localhost:3000';
const API_BASE = `${API_ORIGIN}/api/v1`;

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

let accessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

type AuthListener = () => void;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
  listeners.forEach((listener) => listener());
}

export function subscribeAccessToken(listener: AuthListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Health endpoints live outside the versioned prefix. */
  raw?: boolean;
  /** Do not attempt to refresh the session on a 401 response. */
  skipRefresh?: boolean;
  headers?: Record<string, string>;
}

interface BodyOptions extends RequestOptions {
  body?: unknown;
}

async function readBody<T>(response: Response): Promise<ApiResponse<T>> {
  try {
    return (await response.json()) as ApiResponse<T>;
  } catch {
    // Express emits an HTML 413 when the JSON body exceeds the configured
    // limit; surface that as a readable error instead of a parse failure.
    if (response.status === 413) {
      throw new ApiError(
        'The request is too large. Reduce the upload size and try again.',
        413,
        'PAYLOAD_TOO_LARGE',
      );
    }
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new ApiError(
        'The backend service is starting up or temporarily unavailable. Please wait a few seconds and try again.',
        response.status,
        'BACKEND_UNAVAILABLE',
      );
    }
    throw new ApiError('Server returned an invalid response', response.status, 'INVALID_RESPONSE');
  }
}

function failureFrom<T>(response: Response, body: ApiResponse<T>): ApiError {
  if (body.success) {
    return new ApiError('Request failed', response.status, 'REQUEST_FAILED', body.meta?.requestId);
  }
  return new ApiError(
    body.error.message ?? `Request failed with status ${response.status}`,
    response.status,
    body.error.code ?? 'REQUEST_FAILED',
    body.meta?.requestId,
    body.error.details,
  );
}

const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function performRequest<T>(method: string, path: string, options: BodyOptions): Promise<{ response: Response; body: ApiResponse<T> }> {
  const url = options.raw ? `${API_ORIGIN}${path}` : `${API_BASE}${path}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const init: RequestInit = {
    method,
    credentials: 'include',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(url, init);
    try {
      const body = await readBody<T>(response);
      return { response, body };
    } catch (error) {
      // Retry once when an upstream gateway/cold-start returns a non-JSON 502/503/504
      // before the NestJS backend has booted.
      if (attempt === 0 && TRANSIENT_GATEWAY_STATUSES.has(response.status)) {
        await waitForRetry(2500, options.signal);
        continue;
      }
      throw error;
    }
  }
  throw new ApiError('The backend service is temporarily unavailable.', 503, 'BACKEND_UNAVAILABLE');
}

async function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        // Send the current token so a step-up claim can be carried forward.
        // The server verifies its signature even when the token has expired.
        headers: {
          Accept: 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
      });
    } catch {
      throw new ApiError(
        'The authentication service is temporarily unavailable. Your session has not been cleared.',
        503,
        'BACKEND_UNAVAILABLE',
      );
    }

    let body: ApiResponse<AuthenticatedResult>;
    try {
      body = await readBody<AuthenticatedResult>(response);
    } catch (error) {
      if (response.status >= 500) {
        throw error;
      }
      if (response.status === 401) {
        setAccessToken(null);
        return false;
      }
      throw error;
    }

    if (!response.ok || !body.success) {
      if (
        response.status === 401 ||
        (!body.success && body.error.code === 'UNAUTHENTICATED')
      ) {
        setAccessToken(null);
        return false;
      }
      throw failureFrom(response, body);
    }
    if (!body.data?.accessToken) {
      throw new ApiError('The authentication service returned an invalid session.', 502, 'INVALID_RESPONSE');
    }
    setAccessToken(body.data.accessToken);
    return true;
  })().finally(() => {
      refreshInFlight = null;
  });
  return refreshInFlight;
}

async function request<T>(method: string, path: string, options: BodyOptions = {}): Promise<T> {
  const first = await performRequest<T>(method, path, options);
  if (first.response.ok && first.body.success) return first.body.data;

  const error = failureFrom(first.response, first.body);
  const canRefresh =
    !options.skipRefresh &&
    first.response.status === 401 &&
    error.code === 'UNAUTHENTICATED' &&
    !path.startsWith('/auth/refresh');

  if (canRefresh && (await refreshSession())) {
    const second = await performRequest<T>(method, path, options);
    if (second.response.ok && second.body.success) return second.body.data;
    throw failureFrom(second.response, second.body);
  }

  if (error.code === 'UNAUTHENTICATED' && !options.skipRefresh) setAccessToken(null);
  throw error;
}

export function apiGet<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>('GET', path, options);
}

export function apiPost<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>('POST', path, { ...options, body });
}

export function apiPatch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>('PATCH', path, { ...options, body });
}

export function apiPut<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  return request<T>('PUT', path, { ...options, body });
}

export function apiDelete<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>('DELETE', path, options);
}

export async function apiDownload(path: string): Promise<Blob> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });
  if (!response.ok) {
    const body = await readBody<unknown>(response).catch(() => null);
    throw failureFrom(response, (body ?? { success: false, error: { code: 'DOWNLOAD_FAILED', message: 'Download failed' } }) as ApiResponse<unknown>);
  }
  return response.blob();
}

export async function apiDownloadFile(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; skipAuth?: boolean; defaultFileName?: string } = {},
): Promise<{ blob: Blob; fileName: string }> {
  const headers: Record<string, string> = {};
  if (!options.skipAuth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!response.ok) {
    const body = await readBody<unknown>(response).catch(() => null);
    throw failureFrom(
      response,
      (body ?? { success: false, error: { code: 'DOWNLOAD_FAILED', message: 'Download failed' } }) as ApiResponse<unknown>,
    );
  }
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^";]+)"?/i);
  return {
    blob: await response.blob(),
    fileName: match?.[1] ?? options.defaultFileName ?? 'download.xlsx',
  };
}

export function saveBlobAsFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Login-like calls must not trigger a refresh loop; they own the token result. */
export const publicGet = <T>(path: string, options: RequestOptions = {}): Promise<T> =>
  apiGet<T>(path, { ...options, skipRefresh: true });

export const publicPost = <T>(path: string, body?: unknown): Promise<T> =>
  apiPost<T>(path, body, { skipRefresh: true });
