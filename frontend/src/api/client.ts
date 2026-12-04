export class APIError extends Error {
  constructor(readonly status: number, message: string, readonly data?: unknown) {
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
    let message = raw || `请求失败（HTTP ${response.status}）`;
    let data: unknown;
    if (response.headers.get('Content-Type')?.includes('application/json')) {
      try {
        data = JSON.parse(raw);
        if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') message = data.message;
      } catch { /* Keep the status and response. */ }
    } else if (response.headers.get('Content-Type')?.includes('text/html')) {
      message = `服务返回 HTTP ${response.status}，请检查网关连接。`;
    }
    throw new APIError(response.status, message, data);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const describeError = (error: unknown) =>
  error instanceof Error ? error.message : '请求失败，请重试。';
