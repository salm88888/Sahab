import { auth } from './firebase.ts';

// Kept strictly in JS memory (never persisted to localStorage/sessionStorage);
// persistent driver sessions across reloads use the server-issued HttpOnly cookie.
let driverSessionToken: string | null = null;

export function setDriverSessionToken(token: string | null) {
  driverSessionToken = token;
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'SET_DRIVER_BEARER_TOKEN',
        token,
      });
    }
  } catch {
    // ignore if SW not active
  }
}

export function getDriverSessionToken(): string | null {
  return driverSessionToken;
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (driverSessionToken) {
    headers.Authorization = `Bearer ${driverSessionToken}`;
    return headers;
  }
  const currentUser = auth.currentUser;
  if (currentUser) {
    const token = await currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api${path}`, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errObj = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    const errMsg =
      errObj && typeof errObj.error === 'string' && errObj.error.trim().length > 0
        ? errObj.error
        : `خطأ في الخادم (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}
