import { CSRF_HEADER } from '@pagebin/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Body = Record<string, unknown> | unknown[] | FormData | undefined;

/** Fetch wrapper for /api: JSON in/out, CSRF header, readable errors. */
export async function api<T>(path: string, init: { method?: string; body?: Body; query?: Record<string, string | number | undefined> } = {}): Promise<T> {
  const url = new URL(`/api${path}`, window.location.origin);
  for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));

  const headers: Record<string, string> = { [CSRF_HEADER]: '1', accept: 'application/json' };
  let body: BodyInit | undefined;
  if (init.body instanceof FormData) body = init.body;
  else if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body);
  }

  const res = await fetch(url, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'same-origin' });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? safeJson(text) : undefined;
  if (!res.ok) {
    const message = extractMessage(data) ?? `Request failed (${res.status})`;
    if (res.status === 403 && message === 'password_change_required' && !location.pathname.startsWith('/change-password')) {
      location.assign('/change-password');
    }
    throw new ApiError(message, res.status);
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractMessage(data: unknown): string | null {
  if (!data) return null;
  if (typeof data === 'string') return data;
  const d = data as { message?: unknown; error_description?: unknown };
  if (Array.isArray(d.message)) return d.message.join(', ');
  if (typeof d.message === 'string') return d.message;
  if (typeof d.error_description === 'string') return d.error_description;
  return null;
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
