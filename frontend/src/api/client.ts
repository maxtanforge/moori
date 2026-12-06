import { iMap, type MessageKey } from '../i18n/locales/generated/iMap';
import { formatMessage, t } from '../i18n/locales';

const errors = {
  unauthorized: iMap.error.unauthorized, access_denied: iMap.error.access_denied, csrf_denied: iMap.error.csrf_denied,
  rate_limited: iMap.error.rate_limited, target_busy: iMap.error.target_busy, secret_unavailable: iMap.error.secret_unavailable,
  not_found: iMap.error.not_found, recovery: iMap.error.recovery, unavailable: iMap.error.unavailable,
} as const satisfies Record<string, MessageKey>;

export class APIError extends Error {
  constructor(readonly status: number, message: string, readonly data?: unknown, readonly login = false) {
    super(message);
  }
}

export async function request<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; idempotencyKey?: string } = {}): Promise<T> {
  const { method, body, signal, idempotencyKey } = options;
  const headers = new Headers(body === undefined ? {} : { 'Content-Type': 'application/json' });
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);
  const response = await fetch(path, {
    method, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const raw = (await response.text()).trim();
    let message = raw || formatMessage(iMap.error.http, { status: response.status });
    let data: unknown;
    if (response.headers.get('Content-Type')?.includes('application/json')) {
      try {
        data = JSON.parse(raw);
        if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') message = data.message;
      } catch { /* Keep the status and response. */ }
    } else if (response.headers.get('Content-Type')?.includes('text/html')) {
      message = formatMessage(iMap.error.gateway, { status: response.status });
    }
    throw new APIError(response.status, message, data, path === '/api/v1/auth/login');
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export function describeError(error: unknown): string {
  if (error instanceof APIError && error.data && typeof error.data === 'object' && 'code' in error.data) {
    const code = error.data.code;
    if (code === 'unauthorized' && error.login) return t(iMap.error.login);
    if (code === 'invalid' && error.message === 'invalid request') return t(iMap.error.invalid);
    if (typeof code === 'string' && Object.hasOwn(errors, code)) return t(errors[code as keyof typeof errors]);
  }
  return error instanceof Error ? error.message : t(iMap.error.retry);
}
