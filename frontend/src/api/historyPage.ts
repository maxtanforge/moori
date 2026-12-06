import { createEffect, createSignal, onCleanup } from 'solid-js';
import { createFeedback } from '../i18n/feedback';
import { APIError, describeError, request } from './client';

type HistoryPage<T> = { items: T[]; next?: string | number; total_pages?: number; project?: string };

export function createHistoryPage<T>(endpoint: () => string, confirmSession: () => Promise<void>, parameter = 'after', refreshKey?: () => unknown) {
  const [records, setRecords] = createSignal<HistoryPage<T>>({ items: [] });
  const [cursors, setCursors] = createSignal(['']);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  let active: AbortController | undefined;
  let scope = '';
  onCleanup(() => active?.abort());

  async function load(stack = cursors()) {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    setLoading(true);
    setIssue('');
    try {
      const url = new URL(endpoint(), location.origin);
      url.searchParams.set('limit', '20');
      for (;;) {
        const cursor = stack.at(-1);
        if (cursor) url.searchParams.set(parameter, cursor);
        else url.searchParams.delete(parameter);
        const result = await request<HistoryPage<T>>(url.pathname + url.search, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.items.length || stack.length === 1) {
          setRecords(result);
          setCursors(stack);
          return;
        }
        stack = stack.slice(0, -1);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await confirmSession();
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  createEffect(() => [endpoint(), refreshKey?.()] as const, ([path]) => {
    if (scope !== path) {
      scope = path;
      setRecords({ items: [] });
      setCursors(['']);
      void load(['']);
    } else {
      void load();
    }
  });
  return { records, loading, issue, load, page: () => cursors().length, total: () => records().total_pages,
    hasNext: () => !!records().next,
    previous: () => void load(cursors().slice(0, -1)), next: () => void load([...cursors(), String(records().next)]) };
}
