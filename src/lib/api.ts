import type { Organization, PublicUser } from '../../shared/types.ts';

let authToken: string | null = null;
let refreshPromise: Promise<AuthSessionPayload | null> | null = null;
let onSessionLost: (() => void) | null = null;

export interface AuthSessionPayload {
  token: string;
  user: PublicUser;
  organization: Organization;
}

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setSessionLostHandler(handler: (() => void) | null): void {
  onSessionLost = handler;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly payload: unknown;

  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

export async function restoreSession(): Promise<AuthSessionPayload | null> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'FlowPilot',
        },
      });
      if (!res.ok) {
        authToken = null;
        return null;
      }
      const data = (await res.json()) as AuthSessionPayload;
      authToken = data.token;
      return data;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export async function logoutSession(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'FlowPilot',
      },
    });
  } catch {
    // Ignore network error during logout cleanup
  } finally {
    authToken = null;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { json?: unknown; _retried?: boolean } = {}
): Promise<T> {
  const { json, headers, _retried, ...rest } = options;
  const finalHeaders: Record<string, string> = {
    'X-Requested-With': 'FlowPilot',
    ...(headers as Record<string, string> | undefined),
  };

  if (json !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
  }
  if (authToken) {
    finalHeaders.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(path, {
    ...rest,
    credentials: 'same-origin',
    headers: finalHeaders,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });

  // Attempt one silent cookie-based token refresh on 401 for non-auth routes
  const isAuthRoute = path.startsWith('/api/auth/');
  if (res.status === 401 && !isAuthRoute && !_retried && !rest.signal?.aborted) {
    const refreshed = await restoreSession();
    if (refreshed?.token) {
      return apiFetch<T>(path, { ...options, _retried: true });
    }
    if (onSessionLost) onSessionLost();
  }

  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed with status ${res.status}`;
    throw new ApiError(errMsg, res.status, data);
  }

  return data as T;
}
